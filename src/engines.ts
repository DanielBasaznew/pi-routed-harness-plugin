export type Tier = "economy" | "frontier";
export type RoutingReason = "user" | "continuation" | "retry" | "direct";
export type EngineId = "rules" | "weighted" | "jev";
export type TrustedScopeClass = "ordinary" | "sensitive" | "unknown";

export type FailurePhase =
  | "pre_edit_reproduction"
  | "post_edit_repair_failure"
  | "repeated_no_progress"
  | "newly_introduced_regression"
  | "environment_failure"
  | "genuine_recovery";

export type WorkType =
  | "routine_exploration"
  | "summarization_documentation"
  | "straightforward_implementation"
  | "complex_debugging"
  | "verification_recovery"
  | "sensitive"
  | "unknown";

export interface RoutingContext {
  reason: RoutingReason;
  complexity: "simple" | "complex" | "unknown";
  /** Request words that made complexity "complex": suspected from text, not demonstrated by a failure. */
  complexitySignals?: string[];
  scope?: TrustedScopeClass;
  workType?: WorkType;
  previousModel: { provider: string; id: string; tier: Tier | null } | null;
  previousFloorOverride?: boolean;
  tools: {
    results: number;
    openFailures: number;
    failedTestCommands: number;
    repeatedFailures: number;
    recoveredTestCommands: number;
    preEditReproductionFailures?: number;
    postEditRepairFailures?: number;
    repeatedFailuresWithoutProgress?: number;
    regressionFailures?: number;
    environmentFailures?: number;
    workspaceRevision?: number;
    readTools?: number;
    editTools?: number;
    testTools?: number;
    editedFiles?: number;
    repeatedFileEdits?: number;
    validationFailures?: number;
  };
  diagnostics?: {
    phase: FailurePhase | "none";
    workspaceRevision: number;
    latestFingerprint: string | null;
    unresolvedTests: number;
    latestAction?: "explore" | "edit" | "test" | "delegate" | "other" | "none";
  };
}

export interface Recommendation {
  engine: EngineId;
  tier: Tier;
  thinkingLevel: "low" | "medium" | "high";
  confidence: number;
  reason: string;
  evidence: RoutingContext;
  score?: number;
}

export interface RoutingEngine {
  id: EngineId;
  recommend(context: RoutingContext): Recommendation;
}

/**
 * Effort for a failure that forces the frontier tier. Moving up a model is already one step up, so the first failed
 * repair on ordinary work gets the frontier model at its default effort. High effort needs evidence that a step up was
 * not enough: a repeated failure without progress, a regression, or work already suspected complex or not ordinary.
 */
function escalationThinking(context: RoutingContext): "medium" | "high" {
  const { tools } = context;
  return tools.repeatedFailures > 0 || (tools.repeatedFailuresWithoutProgress ?? 0) > 0 || (tools.regressionFailures ?? 0) > 0
    || context.complexity === "complex" || context.scope !== "ordinary" ? "high" : "medium";
}

function ruleRecommendation(context: RoutingContext): Recommendation {
  const { complexity, previousModel, reason, tools, workType = "unknown" } = context;
  const base = { engine: "rules" as const, evidence: context };
  const preEditRepro = tools.preEditReproductionFailures ?? 0;
  const postEditFailure = tools.postEditRepairFailures ?? 0;
  const repeatedNoProgress = tools.repeatedFailuresWithoutProgress ?? 0;
  const regressions = tools.regressionFailures ?? 0;
  const repeatedFileEdits = tools.repeatedFileEdits ?? 0;
  const escalationFailure = tools.failedTestCommands > 0
    || tools.repeatedFailures > 0
    || postEditFailure > 0
    || repeatedNoProgress > 0
    || regressions > 0;
  if (escalationFailure) {
    const failureReason = regressions > 0
      ? "A newly introduced test regression requires frontier debugging."
      : repeatedNoProgress > 0 || tools.repeatedFailures > 0
        ? "The same operation or test failed repeatedly without progress."
        : "A test command failed after workspace changes.";
    return { ...base, tier: "frontier", thinkingLevel: escalationThinking(context), confidence: 0.85, reason: failureReason };
  }
  if (complexity === "complex" || repeatedFileEdits >= 3 || workType === "complex_debugging") {
    const complexReason = repeatedFileEdits >= 3
      ? "Repeated edits to the same file without passing verification indicate complex debugging."
      : "The request or execution state indicates complex implementation or debugging.";
    return { ...base, tier: "frontier", thinkingLevel: "medium", confidence: 0.75, reason: complexReason };
  }
  if (workType === "verification_recovery" || (tools.recoveredTestCommands > 0 && tools.openFailures === 0 && preEditRepro === 0)) {
    return { ...base, tier: "economy", thinkingLevel: "low", confidence: 0.8,
      reason: "Verification succeeded and no unresolved failure remains open." };
  }
  const routineOrdinary = context.scope === "ordinary" && complexity !== "complex";
  if (preEditRepro > 0 && tools.openFailures === 0
    && (!previousModel?.tier || previousModel.tier === "economy" || context.previousFloorOverride)) {
    const lowPreEdit = complexity === "simple" || routineOrdinary
      || workType === "routine_exploration" || workType === "summarization_documentation"
      || workType === "straightforward_implementation";
    return { ...base, tier: "economy", thinkingLevel: lowPreEdit ? "low" : "medium", confidence: 0.65,
      reason: "Initial pre-edit reproduction failure observed; allow economy tier to attempt repair." };
  }
  if ((workType === "routine_exploration" || workType === "summarization_documentation")
    && tools.openFailures === 0
    && (previousModel?.tier !== "frontier" || context.previousFloorOverride)) {
    return {
      ...base, tier: "economy", thinkingLevel: "low", confidence: 0.75,
      reason: workType === "summarization_documentation"
        ? "Routine summarization or documentation work is suited for economy at low effort."
        : "Routine exploration or information extraction is suited for economy at low effort.",
    };
  }
  if (workType === "straightforward_implementation" && tools.openFailures === 0
    && (previousModel?.tier !== "frontier" || context.previousFloorOverride)) {
    return {
      ...base, tier: "economy", thinkingLevel: "low", confidence: 0.7,
      reason: "Straightforward implementation on verified ordinary scope permits economy at low effort.",
    };
  }
  if (reason !== "user" && previousModel?.tier && !context.previousFloorOverride) {
    const continuationThinking = routineOrdinary && previousModel.tier === "economy" && tools.openFailures === 0
      ? "low" : "medium";
    return { ...base, tier: previousModel.tier, thinkingLevel: continuationThinking, confidence: 0.55,
      reason: "Continue on the previous tier while evidence for a change is limited." };
  }
  if (complexity === "simple" && tools.openFailures === 0) {
    return { ...base, tier: "economy", thinkingLevel: "low", confidence: 0.7,
      reason: "The request resembles a simple lookup with no open failures." };
  }
  if (routineOrdinary && tools.openFailures === 0) {
    return { ...base, tier: "economy", thinkingLevel: "low", confidence: 0.65,
      reason: "Verified ordinary scope with no complexity or failure indicators permits economy at low effort." };
  }
  return { ...base, tier: "frontier", thinkingLevel: "medium", confidence: 0.4,
    reason: "Scope or execution evidence is insufficient to recommend the economy tier." };
}

function weightedRecommendation(context: RoutingContext): Recommendation {
  const { complexity, previousModel, reason, tools, workType = "unknown" } = context;
  const routineWork = complexity === "unknown" && tools.openFailures === 0
    && (workType === "routine_exploration" || workType === "summarization_documentation" || workType === "verification_recovery");
  const complexityScore = routineWork ? 0 : { simple: 0, unknown: 2, complex: 4 }[complexity];
  const routineOrdinary = context.scope === "ordinary" && complexity !== "complex";
  const preEditRepro = tools.preEditReproductionFailures ?? 0;
  const postEditFailure = tools.postEditRepairFailures ?? 0;
  const repeatedNoProgress = tools.repeatedFailuresWithoutProgress ?? 0;
  const regressions = tools.regressionFailures ?? 0;
  const envFailures = tools.environmentFailures ?? 0;
  const repeatedFileEdits = tools.repeatedFileEdits ?? 0;
  const validationFailures = tools.validationFailures ?? 0;
  const sensitiveWork = workType === "sensitive" || context.scope === "sensitive";
  const recovery = (workType === "verification_recovery" || tools.recoveredTestCommands > 0)
    && tools.openFailures === 0 && preEditRepro === 0;
  // Model continuity can retain frontier tier across an unfinished task without escalating thinking effort by itself.
  const continuity = reason !== "user" && previousModel?.tier === "frontier" && !context.previousFloorOverride ? 1 : 0;
  const difficultyScore = Math.max(0, complexityScore + Math.min(tools.openFailures, 2)
    + 3 * Number(tools.failedTestCommands > 0 || postEditFailure > 0)
    + 2 * Number(tools.repeatedFailures > 0 || repeatedNoProgress > 0)
    + 3 * Number(repeatedFileEdits >= 3 && tools.openFailures === 0)
    + 4 * Number(regressions > 0)
    - 2 * Number(recovery));
  const escalationFailure = tools.failedTestCommands > 0 || tools.repeatedFailures > 0 || postEditFailure > 0
    || repeatedNoProgress > 0 || regressions > 0;
  const score = Math.max(0, difficultyScore + continuity);
  const tier = score >= 3 ? "frontier" : "economy";
  const mediumThreshold = routineOrdinary ? 3 : 2;
  const factors = [`${complexity} scope`];
  if (workType !== "unknown") factors.push(`work=${workType}`);
  if (routineOrdinary) factors.push("verified ordinary scope");
  if (sensitiveWork) factors.push("trusted sensitive workspace floor");
  if (tools.openFailures) factors.push("open tool failures");
  if (tools.failedTestCommands || postEditFailure) factors.push("failing post-edit test commands");
  if (tools.repeatedFailures || repeatedNoProgress) factors.push("repeated failures without progress");
  if (repeatedFileEdits >= 3) factors.push("repeated edits without passing verification");
  if (validationFailures) factors.push("tool validation failures");
  if (regressions) factors.push("newly introduced test regressions");
  if (preEditRepro) factors.push("initial pre-edit reproduction failure");
  if (envFailures) factors.push("environment failure");
  if (continuity) factors.push("previous frontier tier");
  if (recovery) factors.push("verification or test recovery");
  return {
    engine: "weighted",
    tier,
    thinkingLevel: difficultyScore >= 5 ? (escalationFailure ? escalationThinking(context) : "high") : difficultyScore >= mediumThreshold ? "medium" : "low",
    confidence: Math.min(0.9, 0.5 + Math.abs(score - 2.5) * 0.1),
    reason: `Score ${score} (frontier threshold 3, difficulty ${difficultyScore}) from ${factors.join(", ")}.`,
    evidence: context,
    score,
  };
}

const engines: Record<EngineId, RoutingEngine> = {
  rules: { id: "rules", recommend: ruleRecommendation },
  weighted: { id: "weighted", recommend: weightedRecommendation },
  jev: { id: "jev", recommend: (context) => ({ ...weightedRecommendation(context), engine: "jev" }) },
};

export function selectEngine(setting: string | undefined): RoutingEngine | undefined {
  if (setting === undefined) return undefined;
  if (setting === "rules" || setting === "weighted" || setting === "jev") return engines[setting];
  throw new Error("ROUTED_HARNESS_ENGINE must be rules, weighted, or jev");
}
