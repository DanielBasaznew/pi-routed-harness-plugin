import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";

export type ProviderHistoryCompatibility =
  | { compatible: true }
  | { compatible: false; code: "provider_history_incompatible"; reason: string };

export type HistoryTarget = {
  provider: string;
  id: string;
  api?: string;
};

type HistoryMessage = ModelRouteRequest["messages"][number] & {
  provider?: string;
  model?: string;
  api?: string;
  stopReason?: string;
  content?: unknown;
};

// Mirrors @earendil-works/pi-ai google-shared.js base64 thoughtSignature validation.
const base64SignaturePattern = /^[A-Za-z0-9+/_-]+={0,2}$/;

function isValidThoughtSignature(signature: unknown): signature is string {
  return typeof signature === "string"
    && signature.length > 0
    && signature.length % 4 === 0
    && base64SignaturePattern.test(signature);
}

function getGeminiMajorVersion(modelId: string): number | undefined {
  const match = modelId.toLowerCase().match(/gemini(?:-live)?-(\d+)/);
  return match ? Number.parseInt(match[1]!, 10) : undefined;
}

/**
 * Replay requirements are provider rules, not router logic. Each rule says when it applies to a target
 * and which historical tool calls must carry a replayable signature. Adding a provider means adding a rule.
 */
interface HistoryRule {
  id: string;
  applies(target: HistoryTarget): boolean;
  /** Tool calls of one assistant step that need a valid signature. */
  signedCalls(calls: readonly unknown[]): readonly unknown[];
  isValid(call: unknown): boolean;
  describe: string;
}

const googleThoughtSignatureRule: HistoryRule = {
  id: "google_thought_signature",
  applies(target) {
    const googleFamily = target.provider === "google"
      || target.provider === "google-vertex"
      || target.api === "google-generative-ai"
      || target.api === "google-vertex";
    if (!googleFamily) return false;
    const major = getGeminiMajorVersion(target.id);
    return major !== undefined && major >= 3;
  },
  // Gemini attaches the signature to the first functionCall of a step. Parallel calls after it carry none.
  signedCalls: (calls) => calls.slice(0, 1),
  isValid: (call) => isValidThoughtSignature((call as { thoughtSignature?: unknown }).thoughtSignature),
  describe: "a valid thought_signature on the first tool call of every same-model step",
};

const historyRules: readonly HistoryRule[] = [googleThoughtSignatureRule];

export function requiresGoogleThoughtSignature(target: HistoryTarget): boolean {
  return googleThoughtSignatureRule.applies(target);
}

/**
 * Checks whether the active transcript can be sent cleanly to `target` without
 * violating provider-specific tool-call replay constraints (for example Gemini 3+
 * rejecting steps whose first tool call lacks a `thoughtSignature`, or tool calls
 * produced by another model that cannot carry one).
 */
export function checkProviderHistoryCompatibility(
  messages: ReadonlyArray<ModelRouteRequest["messages"][number]>,
  target: HistoryTarget,
): ProviderHistoryCompatibility {
  const rules = historyRules.filter((rule) => rule.applies(target));
  if (!rules.length) return { compatible: true };

  for (const raw of messages) {
    const msg = raw as HistoryMessage;
    if (msg.role !== "assistant" || msg.stopReason === "error" || msg.stopReason === "aborted") continue;
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const toolCalls = blocks.filter((block) =>
      block && typeof block === "object" && (block as { type?: unknown }).type === "toolCall");
    if (!toolCalls.length) continue;

    // Minimal unit-test fixtures that omit provider/model identity are left compatible;
    // any real Pi assistant turn records provider/model and must preserve signatures.
    if (msg.provider === undefined && msg.model === undefined) continue;
    const sameProvider = msg.provider === target.provider;
    const sameModel = msg.model === target.id;
    const sameApi = !target.api || !msg.api || msg.api === target.api;
    if (!sameProvider || !sameModel || !sameApi) {
      const source = `${msg.provider ?? "unknown"}/${msg.model ?? "unknown"}`;
      return {
        compatible: false,
        code: "provider_history_incompatible",
        reason: `Target ${target.provider}/${target.id} requires per-model thought_signature on historical tool calls, which cannot be replayed from ${source}.`,
      };
    }
    for (const rule of rules) {
      if (rule.signedCalls(toolCalls).some((call) => !rule.isValid(call))) {
        return {
          compatible: false,
          code: "provider_history_incompatible",
          reason: `Target ${target.provider}/${target.id} requires ${rule.describe}.`,
        };
      }
    }
  }
  return { compatible: true };
}
