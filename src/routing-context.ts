import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type { FailurePhase, RoutingContext, TrustedScopeClass, WorkType } from "./engines.ts";

type ModelRef = { provider: string; id: string };
type ToolAction = "explore" | "edit" | "test" | "delegate" | "other";
const simpleTask = /^(?:(?:please|first)\s+)*(?:read|list|show|locate|find|summarize|identify)\b/i;
const docSummaryTask = /^(?:(?:please|first)\s+)*(?:summarize|summarise|document|draft(?:\s+(?:a|the|short|concise|brief))?\s+(?:doc|docs|documentation|readme|summary|notes?|changelog)|explain|describe)\b/i;
const exploreOnlyTask = /^(?:(?:please|first)\s+)*(?:read|list|show|locate|find|search|inspect|identify|extract|check)\b/i;
const implementationVerb = /\b(?:fix|edit|patch|implement|modify|update|rewrite|create|add|remove|refactor|debug|solve)\b/i;
const straightforwardEditTask = /^(?:(?:please|first)\s+)*(?:fix|edit|update|patch|implement|add|change|rename)\b/i;
const complexTask = /\b(?:refactor|migration|migrate|race condition|concurrency|deadlock|regression|cross-module|multiple files|root cause|architecture)\b/i;
const complexTerms = new RegExp(complexTask.source, "gi");
/** Phrases that contain a complexity word but name an ordinary artifact, for example "add a regression test". */
const incidentalTerms = /\bregression\s+(?:tests?|suite|coverage)\b|\b(?:architecture|migration)\s+(?:docs?|documentation|diagrams?|notes?|guides?|overview)\b/gi;
const diagnosisTask = /\b(?:root cause|diagnos\w*|debug\w*|investigat\w*|why)\b/i;

/**
 * Complexity suspected from the request text. The words only count when the request asks for work on them: reading or
 * describing a topic ("summarize the architecture") is not complex, diagnosing it is. This is suspicion, not evidence;
 * demonstrated difficulty comes from the failure signals below. Only fixed vocabulary is returned, never task text.
 */
function suspectedComplexity(task: string): string[] {
  const readOnly = (docSummaryTask.test(task) || exploreOnlyTask.test(task)) && !implementationVerb.test(task);
  if (readOnly && !diagnosisTask.test(task)) return [];
  return [...new Set((task.replace(incidentalTerms, " ").match(complexTerms) ?? []).map((term) => term.toLowerCase()))];
}
const testCommand = /^(?:pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|npm\s+(?:test|run\s+test)\b|(?:pnpm|yarn|bun|cargo|go)\s+test\b|node\s+--test\b|make\s+test\b)/;
const exploreToolNames = new Set(["task_read", "task_read_many", "task_list", "task_search", "read", "grep", "find", "ls"]);
const editToolNames = new Set(["task_edit", "task_patch", "edit", "write"]);
const delegateToolNames = new Set(["task_delegate"]);

function extractEditPaths(name: string, args: Record<string, unknown>): string[] {
  if (name === "task_patch" && Array.isArray(args.changes)) {
    const unique = new Set<string>();
    for (const change of args.changes) {
      if (change && typeof change === "object" && typeof (change as { path?: unknown }).path === "string") {
        unique.add((change as { path: string }).path);
      }
    }
    return [...unique];
  }
  return typeof args.path === "string" ? [args.path] : [];
}

type ToolOutcomeRecord = {
  category?: unknown;
  executed?: unknown;
  workspaceRevision?: unknown;
  failureFingerprint?: unknown;
  failedTests?: unknown;
  phase?: unknown;
};

function getOutcomeObject(message: { details?: unknown }): ToolOutcomeRecord | undefined {
  return message.details && typeof message.details === "object"
    ? (message.details as { outcome?: ToolOutcomeRecord }).outcome
    : undefined;
}

function readToolOutcome(message: { details?: unknown; content?: unknown }) {
  const details = getOutcomeObject(message);
  if (details && typeof details === "object") {
    if (details.category === "policy_rejected") return "policy_rejected" as const;
    if (details.category === "validation_error") return "validation_error" as const;
    if (details.category === "runtime_limit") return "runtime_limit" as const;
    if (details.category === "execution_failed") return "execution_failed" as const;
  }
  const text = Array.isArray(message.content)
    ? message.content.map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text"
      ? String((part as { text?: unknown }).text ?? "") : "")).join(" ").trim()
    : "";
  if (text.startsWith("Coding task test is not allowed.") || text.startsWith("Coding mode permits only its workspace tools.")) {
    return "policy_rejected" as const;
  }
  if (text.startsWith("Sandboxed test could not run or exceeded its time or output limit.")) {
    return "runtime_limit" as const;
  }
  return "failure" as const;
}

function isPhase(value: unknown): value is FailurePhase {
  return value === "pre_edit_reproduction"
    || value === "post_edit_repair_failure"
    || value === "repeated_no_progress"
    || value === "newly_introduced_regression"
    || value === "environment_failure"
    || value === "genuine_recovery";
}

/** task_test reports at most this many failing test names. */
const maxReportedFailedTests = 64;

export function buildRoutingContext(
  request: Pick<ModelRouteRequest, "messages" | "previous" | "failed" | "reason">,
  economy: ModelRef,
  frontier: ModelRef,
  previousFloorOverride = false,
  trustedRevision?: number,
  trustedScope?: TrustedScopeClass,
): RoutingContext {
  const lastUser = request.messages.findLastIndex((message) => message.role === "user");
  const user = request.messages[lastUser];
  const content = user?.role === "user" ? user.content : [];
  const task = (typeof content === "string" ? content : content
    .map((part) => part.type === "text" ? part.text : "").join(" ")).trim();
  const complexitySignals = suspectedComplexity(task);
  const complexity = complexitySignals.length ? "complex" : simpleTask.test(task) ? "simple" : "unknown";

  const calls = new Map<string, { key: string; test: boolean; structuredTaskTest: boolean; isEdit: boolean; action: ToolAction; editPaths: string[] }>();
  const failures = new Map<string, { count: number; test: boolean; phase?: FailurePhase }>();
  const reproFailures = new Set<string>();
  const passedTests = new Set<string>();
  // `failedSubtests` accumulates (regression detection); `lastFailing` is the latest run only (progress detection).
  const testHistory = new Map<string, { open: boolean; lastRevision: number; lastFingerprint: string | null;
    failedSubtests: Set<string>; lastFailing: readonly string[] }>();
  const recoveredTests = new Set<string>();
  const editedFiles = new Set<string>();
  const editsSincePass = new Map<string, number>();
  let results = 0;
  let readTools = 0;
  let editTools = 0;
  let testTools = 0;
  let latestAction: ToolAction | "none" = "none";
  let workspaceRevision = 0;
  let environmentFailures = 0;
  let validationFailures = 0;
  let latestPhase: FailurePhase | "none" = "none";
  let latestFingerprint: string | null = null;

  for (const message of request.messages.slice(lastUser + 1)) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const command = part.arguments.command;
        const bash = part.name === "bash" && typeof command === "string" ? command.trim() : null;
        const name = part.arguments.name;
        const taskTest = part.name === "task_test" && typeof name === "string" && /^[a-z0-9_-]+$/i.test(name);
        const test = taskTest || bash !== null && !/[;&|<>\x60$\r\n]/.test(bash) && testCommand.test(bash);
        const isEdit = editToolNames.has(part.name);
        const action: ToolAction = test ? "test"
          : isEdit ? "edit"
          : exploreToolNames.has(part.name) ? "explore"
          : delegateToolNames.has(part.name) ? "delegate"
          : "other";
        calls.set(part.id, {
          key: JSON.stringify([part.name, taskTest ? name : part.arguments]),
          // Treat compound shell commands as ambiguous, even if they mention a test runner.
          test,
          structuredTaskTest: taskTest,
          isEdit,
          action,
          editPaths: isEdit ? extractEditPaths(part.name, part.arguments) : [],
        });
      }
    } else if (message.role === "toolResult") {
      results += 1;
      const call = calls.get(message.toolCallId);
      const key = call?.key ?? JSON.stringify(["unmatched", message.toolCallId]);
      const outcome = getOutcomeObject(message);
      const outcomeRev = typeof outcome?.workspaceRevision === "number" && Number.isSafeInteger(outcome.workspaceRevision)
        && outcome.workspaceRevision >= 0 ? outcome.workspaceRevision : undefined;
      if (!message.isError && call?.isEdit) {
        workspaceRevision = outcomeRev !== undefined ? Math.max(workspaceRevision + 1, outcomeRev) : workspaceRevision + 1;
      } else if (outcomeRev !== undefined) {
        workspaceRevision = Math.max(workspaceRevision, outcomeRev);
      }

      if (message.isError) {
        const classification = readToolOutcome(message);
        if (classification === "policy_rejected") continue;
        if (classification === "validation_error") {
          validationFailures += 1;
          latestAction = call?.action ?? "other";
          continue;
        }
        if (call?.action === "explore") readTools += 1;
        else if (call?.action === "edit") editTools += 1;
        else if (call?.test) testTools += 1;
        latestAction = call?.action ?? "other";
        if (classification === "runtime_limit") {
          environmentFailures += 1;
          latestPhase = "environment_failure";
          continue;
        }
        if (!call?.test) {
          const nextCount = (failures.get(key)?.count ?? 0) + 1;
          failures.set(key, { count: nextCount, test: false, ...(nextCount > 1 ? { phase: "repeated_no_progress" as const } : {}) });
          recoveredTests.delete(key);
          if (nextCount > 1) latestPhase = "repeated_no_progress";
          continue;
        }
        if (!call.structuredTaskTest) {
          const nextCount = (failures.get(key)?.count ?? 0) + 1;
          const phase: FailurePhase = nextCount > 1 ? "repeated_no_progress" : "post_edit_repair_failure";
          failures.set(key, { count: nextCount, test: true, phase });
          recoveredTests.delete(key);
          latestPhase = phase;
          continue;
        }

        const rev = outcomeRev ?? workspaceRevision;
        const fingerprint = typeof outcome?.failureFingerprint === "string" && outcome.failureFingerprint
          ? outcome.failureFingerprint : key;
        const subtests = Array.isArray(outcome?.failedTests)
          ? outcome.failedTests.filter((item): item is string => typeof item === "string") : [];
        const prev = testHistory.get(key);
        const newSubtests = subtests.filter((item) => !prev?.failedSubtests.has(item));
        const inferredPhase: FailurePhase = rev > 0 && (passedTests.has(key) || (prev?.open && newSubtests.length > 0))
          ? "newly_introduced_regression"
          // A pre-edit reproduction is a baseline, not a repair attempt, so it cannot be repeated against.
          : prev?.open && prev.lastRevision > 0 && (prev.lastRevision === rev || prev.lastFingerprint === fingerprint)
            ? "repeated_no_progress"
            : rev === 0 && !prev?.open
              ? "pre_edit_reproduction"
              : "post_edit_repair_failure";
        const phase = isPhase(outcome?.phase) ? outcome.phase : inferredPhase;
        latestPhase = phase;
        latestFingerprint = fingerprint;
        recoveredTests.delete(key);

        if (phase === "pre_edit_reproduction") {
          reproFailures.add(key);
          testHistory.set(key, {
            open: true,
            lastRevision: rev,
            lastFingerprint: fingerprint,
            failedSubtests: new Set(subtests),
            lastFailing: subtests,
          });
        } else {
          reproFailures.delete(key);
          // Only failures after a change count as attempts. Fixing some failing tests without adding any is progress,
          // which restarts the count. Truncated lists cannot show this.
          const progressed = phase === "post_edit_repair_failure" && prev !== undefined && subtests.length > 0
            && subtests.length < prev.lastFailing.length && prev.lastFailing.length < maxReportedFailedTests
            && subtests.every((item) => prev.lastFailing.includes(item));
          const prevOpenCount = progressed ? 0 : failures.get(key)?.count ?? 0;
          const nextCount = phase === "repeated_no_progress" ? Math.max(2, prevOpenCount + 1) : prevOpenCount + 1;
          failures.set(key, { count: nextCount, test: true, phase });
          testHistory.set(key, {
            open: true,
            lastRevision: rev,
            lastFingerprint: fingerprint,
            failedSubtests: new Set([...(prev?.failedSubtests ?? []), ...subtests]),
            lastFailing: subtests,
          });
        }
      } else {
        if (call?.action === "explore") readTools += 1;
        else if (call?.action === "edit") {
          editTools += 1;
          for (const editPath of call.editPaths) {
            editedFiles.add(editPath);
            editsSincePass.set(editPath, (editsSincePass.get(editPath) ?? 0) + 1);
          }
        } else if (call?.test) {
          testTools += 1;
          editsSincePass.clear();
        }
        latestAction = call?.action ?? "other";
        if (call?.test) passedTests.add(key);
        const clearedFailure = failures.delete(key);
        const clearedRepro = reproFailures.delete(key);
        const prev = testHistory.get(key);
        if (prev) prev.open = false;
        if ((clearedFailure || clearedRepro) && call?.test) {
          recoveredTests.add(key);
          latestPhase = "genuine_recovery";
        }
      }
    }
  }
  const open = [...failures.values()];
  const openFailures = open.length;
  const failedTestCommands = open.filter((failure) => failure.test).length;
  const repeatedFailures = open.filter((failure) => failure.count > 1).length;
  const preEditReproductionFailures = reproFailures.size;
  const postEditRepairFailures = open.filter((failure) => failure.phase === "post_edit_repair_failure").length;
  const repeatedFailuresWithoutProgress = open.filter((failure) => failure.phase === "repeated_no_progress").length;
  const regressionFailures = open.filter((failure) => failure.phase === "newly_introduced_regression").length;
  const recoveredTestCommands = openFailures === 0 && preEditReproductionFailures === 0 ? recoveredTests.size : 0;
  const repeatedFileEdits = Math.max(0, ...editsSincePass.values());
  const hasEscalationFailure = failedTestCommands > 0
    || repeatedFailures > 0
    || postEditRepairFailures > 0
    || repeatedFailuresWithoutProgress > 0
    || regressionFailures > 0
    || openFailures > 0;
  let workType: WorkType = "unknown";
  if (trustedScope === "sensitive") {
    workType = "sensitive";
  } else if (hasEscalationFailure || repeatedFileEdits >= 3) {
    workType = "complex_debugging";
  } else if (preEditReproductionFailures === 0
    && ((recoveredTestCommands > 0 && openFailures === 0)
      || (complexity !== "complex" && editTools > 0 && latestAction === "test"))) {
    workType = "verification_recovery";
  } else if (complexity === "complex") {
    workType = "complex_debugging";
  } else if (request.reason !== "user" && results > 0) {
    if (editTools === 0 && readTools > 0 && latestAction === "explore" && preEditReproductionFailures === 0) {
      workType = "routine_exploration";
    } else if (editTools > 0 && trustedScope === "ordinary"
      && editedFiles.size <= 2 && repeatedFileEdits < 3
      && (latestAction === "edit" || (workspaceRevision > 0 && preEditReproductionFailures > 0))) {
      workType = "straightforward_implementation";
    } else if (docSummaryTask.test(task)) {
      workType = "summarization_documentation";
    } else if (exploreOnlyTask.test(task) && !implementationVerb.test(task)) {
      workType = "routine_exploration";
    }
  } else if (docSummaryTask.test(task)) {
    workType = "summarization_documentation";
  } else if (exploreOnlyTask.test(task) && !implementationVerb.test(task)) {
    workType = "routine_exploration";
  } else if (trustedScope === "ordinary" && straightforwardEditTask.test(task)) {
    workType = "straightforward_implementation";
  }
  const effectiveRevision = Math.max(trustedRevision ?? 0, workspaceRevision);
  const previous = request.failed?.model ?? request.previous?.model;
  const tier = previous?.provider === economy.provider && previous?.id === economy.id ? "economy"
    : previous?.provider === frontier.provider && previous?.id === frontier.id ? "frontier" : null;
  return {
    reason: request.reason,
    complexity,
    ...(complexitySignals.length ? { complexitySignals } : {}),
    ...(trustedScope ? { scope: trustedScope } : {}),
    workType,
    previousModel: previous ? { provider: previous.provider, id: previous.id, tier } : null,
    ...(previousFloorOverride ? { previousFloorOverride: true } : {}),
    tools: {
      results,
      openFailures,
      failedTestCommands,
      repeatedFailures,
      recoveredTestCommands,
      preEditReproductionFailures,
      postEditRepairFailures,
      repeatedFailuresWithoutProgress,
      regressionFailures,
      environmentFailures,
      workspaceRevision: effectiveRevision,
      readTools,
      editTools,
      testTools,
      editedFiles: editedFiles.size,
      repeatedFileEdits,
      validationFailures,
    },
    diagnostics: {
      phase: latestPhase,
      workspaceRevision: effectiveRevision,
      latestFingerprint,
      unresolvedTests: failedTestCommands + preEditReproductionFailures,
      latestAction,
    },
  };
}
