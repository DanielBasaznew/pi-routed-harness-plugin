import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type { RoutingContext } from "./engines.ts";

type ModelRef = { provider: string; id: string };
const simpleTask = /^(?:(?:please|first)\s+)*(?:read|list|show|locate|find|summarize|identify)\b/i;
const complexTask = /\b(?:refactor|migration|migrate|race condition|concurrency|deadlock|regression|cross-module|multiple files|root cause|architecture)\b/i;
const testCommand = /^(?:pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|npm\s+(?:test|run\s+test)\b|(?:pnpm|yarn|bun|cargo|go)\s+test\b|node\s+--test\b|make\s+test\b)/;

type ToolOutcomeRecord = { category?: unknown; executed?: unknown };

function readToolOutcome(message: { details?: unknown; content?: unknown }) {
  const details = message.details && typeof message.details === "object"
    ? (message.details as { outcome?: ToolOutcomeRecord }).outcome
    : undefined;
  if (details && typeof details === "object") {
    if (details.category === "policy_rejected" || details.category === "validation_error") return "rejected" as const;
    if (details.category === "runtime_limit") return "runtime_limit" as const;
    if (details.category === "execution_failed") return "execution_failed" as const;
  }
  const text = Array.isArray(message.content)
    ? message.content.map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text"
      ? String((part as { text?: unknown }).text ?? "") : "")).join(" ").trim()
    : "";
  if (text.startsWith("Coding task test is not allowed.") || text.startsWith("Coding mode permits only its workspace tools.")) {
    return "rejected" as const;
  }
  if (text.startsWith("Sandboxed test could not run or exceeded its time or output limit.")) {
    return "runtime_limit" as const;
  }
  return "failure" as const;
}

export function buildRoutingContext(
  request: Pick<ModelRouteRequest, "messages" | "previous" | "failed" | "reason">,
  economy: ModelRef,
  frontier: ModelRef,
  previousFloorOverride = false,
): RoutingContext {
  const lastUser = request.messages.findLastIndex((message) => message.role === "user");
  const user = request.messages[lastUser];
  const content = user?.role === "user" ? user.content : [];
  const task = (typeof content === "string" ? content : content
    .map((part) => part.type === "text" ? part.text : "").join(" ")).trim();
  const complexity = complexTask.test(task) ? "complex" : simpleTask.test(task) ? "simple" : "unknown";

  const calls = new Map<string, { key: string; test: boolean }>();
  const failures = new Map<string, { count: number; test: boolean }>();
  const recoveredTests = new Set<string>();
  let results = 0;
  for (const message of request.messages.slice(lastUser + 1)) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const command = part.arguments.command;
        const bash = part.name === "bash" && typeof command === "string" ? command.trim() : null;
        const name = part.arguments.name;
        const taskTest = part.name === "task_test" && typeof name === "string" && /^[a-z0-9_-]+$/i.test(name);
        calls.set(part.id, {
          key: JSON.stringify([part.name, taskTest ? name : part.arguments]),
          // Treat compound shell commands as ambiguous, even if they mention a test runner.
          test: taskTest || bash !== null && !/[;&|<>\x60$\r\n]/.test(bash) && testCommand.test(bash),
        });
      }
    } else if (message.role === "toolResult") {
      results += 1;
      const call = calls.get(message.toolCallId);
      const key = call?.key ?? JSON.stringify(["unmatched", message.toolCallId]);
      if (message.isError) {
        const classification = readToolOutcome(message);
        if (classification !== "rejected") {
          const isFailedTest = Boolean(call?.test) && classification !== "runtime_limit";
          failures.set(key, { count: (failures.get(key)?.count ?? 0) + 1, test: isFailedTest });
          recoveredTests.delete(key);
        }
      } else if (failures.delete(key) && call?.test) {
        recoveredTests.add(key);
      }
    }
  }
  const open = [...failures.values()];
  const previous = request.failed?.model ?? request.previous?.model;
  const tier = previous?.provider === economy.provider && previous?.id === economy.id ? "economy"
    : previous?.provider === frontier.provider && previous?.id === frontier.id ? "frontier" : null;
  return {
    reason: request.reason,
    complexity,
    previousModel: previous ? { provider: previous.provider, id: previous.id, tier } : null,
    ...(previousFloorOverride ? { previousFloorOverride: true } : {}),
    tools: {
      results,
      openFailures: open.length,
      failedTestCommands: open.filter((failure) => failure.test).length,
      repeatedFailures: open.filter((failure) => failure.count > 1).length,
      recoveredTestCommands: recoveredTests.size,
    },
  };
}
