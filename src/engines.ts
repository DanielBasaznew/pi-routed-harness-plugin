export type Tier = "economy" | "frontier";
export type RoutingReason = "user" | "continuation" | "retry" | "direct";
export type EngineId = "rules" | "weighted";

export interface RoutingContext {
  reason: RoutingReason;
  complexity: "simple" | "complex" | "unknown";
  previousModel: { provider: string; id: string; tier: Tier | null } | null;
  previousFloorOverride?: boolean;
  tools: {
    results: number;
    openFailures: number;
    failedTestCommands: number;
    repeatedFailures: number;
    recoveredTestCommands: number;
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

function ruleRecommendation(context: RoutingContext): Recommendation {
  const { complexity, previousModel, reason, tools } = context;
  const base = { engine: "rules" as const, evidence: context };
  if (tools.failedTestCommands > 0 || tools.repeatedFailures > 0) {
    return { ...base, tier: "frontier", thinkingLevel: "high", confidence: 0.85,
      reason: tools.failedTestCommands > 0 ? "A test command is still failing." : "The same tool operation failed repeatedly." };
  }
  if (complexity === "complex") {
    return { ...base, tier: "frontier", thinkingLevel: "medium", confidence: 0.75,
      reason: "The request includes indicators of complex work." };
  }
  if (tools.recoveredTestCommands > 0 && tools.openFailures === 0) {
    return { ...base, tier: "economy", thinkingLevel: "low", confidence: 0.8,
      reason: "A previously failing test command succeeded and no observed failure remains open." };
  }
  if (reason !== "user" && previousModel?.tier && !context.previousFloorOverride) {
    return { ...base, tier: previousModel.tier, thinkingLevel: "medium", confidence: 0.55,
      reason: "Continue on the previous tier while evidence for a change is limited." };
  }
  if (complexity === "simple" && tools.openFailures === 0) {
    return { ...base, tier: "economy", thinkingLevel: "low", confidence: 0.7,
      reason: "The request resembles a simple lookup with no open failures." };
  }
  return { ...base, tier: "frontier", thinkingLevel: "medium", confidence: 0.4,
    reason: "Scope or execution evidence is insufficient to recommend the economy tier." };
}

function weightedRecommendation(context: RoutingContext): Recommendation {
  const { complexity, previousModel, reason, tools } = context;
  const complexityScore = { simple: 0, unknown: 2, complex: 4 }[complexity];
  const recovery = tools.recoveredTestCommands > 0 && tools.openFailures === 0;
  const continuity = reason !== "user" && previousModel?.tier === "frontier" && !context.previousFloorOverride ? 1 : 0;
  const score = Math.max(0, complexityScore + Math.min(tools.openFailures, 2)
    + 3 * Number(tools.failedTestCommands > 0) + 2 * Number(tools.repeatedFailures > 0)
    + continuity - 2 * Number(recovery));
  const tier = score >= 3 ? "frontier" : "economy";
  const factors = [`${complexity} scope`];
  if (tools.openFailures) factors.push("open tool failures");
  if (tools.failedTestCommands) factors.push("failing test commands");
  if (tools.repeatedFailures) factors.push("repeated tool failures");
  if (continuity) factors.push("previous frontier tier");
  if (recovery) factors.push("successful retry of a failing test command");
  return {
    engine: "weighted",
    tier,
    thinkingLevel: score >= 5 ? "high" : score >= 2 ? "medium" : "low",
    confidence: Math.min(0.9, 0.5 + Math.abs(score - 2.5) * 0.1),
    reason: `Score ${score} (frontier threshold 3) from ${factors.join(", ")}.`,
    evidence: context,
    score,
  };
}

const engines: Record<EngineId, RoutingEngine> = {
  rules: { id: "rules", recommend: ruleRecommendation },
  weighted: { id: "weighted", recommend: weightedRecommendation },
};

export function selectEngine(setting: string | undefined): RoutingEngine | undefined {
  if (setting === undefined) return undefined;
  if (setting === "rules" || setting === "weighted") return engines[setting];
  throw new Error("ROUTED_HARNESS_ENGINE must be rules or weighted");
}
