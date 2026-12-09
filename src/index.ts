import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI, ModelRouteRequest } from "@earendil-works/pi-coding-agent";

type Model = ModelRouteRequest["model"];
type ModelRef = { provider: string; id: string };
const rule = "temporary-tool-follow-up-v1";

function modelRef(model: Model): ModelRef {
  return { provider: model.provider, id: model.id };
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

function readModelRef(value: string | undefined, variable: string): ModelRef {
  const separator = value?.indexOf("/") ?? -1;
  if (!value || separator < 1 || separator === value.length - 1 || /\s/.test(value)) {
    throw new Error(`Set ${variable} to a physical model as provider/model-id`);
  }
  return { provider: value.slice(0, separator), id: value.slice(separator + 1) };
}

// Step 2 integration rule. A new user request starts on A. A tool result
// advances the current request to B. Retries reuse the failed physical model.
export function chooseModel(
  request: Pick<ModelRouteRequest, "reason" | "previous" | "failed" | "messages">,
  modelA: ModelRef,
  modelB: ModelRef,
): ModelRef {
  if (request.reason === "user") return modelA;
  if (request.reason === "retry" && request.failed) return modelRef(request.failed.model);
  if (request.reason === "continuation" && request.messages.at(-1)?.role === "toolResult") {
    return modelB;
  }
  return request.previous ? modelRef(request.previous.model) : modelA;
}

export default function routedHarnessProbe(pi: ExtensionAPI): void {
  const tracePath = process.env.ROUTED_HARNESS_TRACE;
  const runId = randomUUID();
  function write(record: object): void {
    if (tracePath) appendFileSync(tracePath, JSON.stringify({ runId, rule, ...record }) + "\n", { mode: 0o600 });
  }

  function makeCall(request: ModelRouteRequest, selected: ModelRef) {
    const previous = request.failed?.model ?? request.previous?.model;
    return {
      requestId: randomUUID(),
      reason: request.reason,
      selected,
      previous: previous ? modelRef(previous) : null,
      switchPlanned: previous ? !sameModel(previous, selected) : false,
    };
  }

  let pending: { call: ReturnType<typeof makeCall>; startedAt: number } | undefined;

  pi.on("session_start", () => write({ type: "extension_loaded", model: "routed-harness/probe" }));
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || !pending) return;
    const { call, startedAt } = pending;
    pending = undefined;
    const dispatched = { provider: message.provider, id: message.model };
    const matched = sameModel(call.selected, dispatched);
    const { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } = message.usage;
    const hasUsage = matched && (
      (message.stopReason !== "error" && message.stopReason !== "aborted") ||
      input > 0 || output > 0 || totalTokens > 0 || cacheRead > 0 || cacheWrite > 0
    );
    write({
      type: "call",
      ...call,
      dispatched,
      matched,
      switched: matched ? call.switchPlanned : null,
      effectiveThinkingLevel: matched ? message.thinkingLevel ?? null : null,
      providerThinkingLevel: matched ? message.providerThinkingLevel ?? null : null,
      stopReason: message.stopReason,
      usage: hasUsage ? { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } : null,
      latencyMs: matched ? message.durationMs ?? performance.now() - startedAt : null,
      latencySource: matched ? (message.durationMs === undefined ? "route_to_message_end" : "pi_response") : null,
    });
  });
  pi.on("agent_settled", () => {
    if (!pending) return;
    write({ type: "call_unobserved", ...pending.call });
    pending = undefined;
  });

  pi.registerVirtualModel({
    provider: "routed-harness",
    id: "probe",
    name: "Routed Harness integration probe",
    thinkingLevels: ["off", "low", "medium", "high"],
    route(request, ctx) {
      const modelA = readModelRef(process.env.ROUTED_HARNESS_MODEL_A, "ROUTED_HARNESS_MODEL_A");
      const modelB = readModelRef(process.env.ROUTED_HARNESS_MODEL_B, "ROUTED_HARNESS_MODEL_B");
      if (sameModel(modelA, modelB)) throw new Error("Configure two distinct physical models");

      const selected = chooseModel(request, modelA, modelB);
      const model = ctx.modelRegistry.find(selected.provider, selected.id);
      if (!model || model.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(model)) {
        throw new Error("The selected probe model is unavailable or missing provider authentication");
      }

      const call = makeCall(request, selected);
      if (request.reason === "direct") {
        // Pi's agent-loop message_end cannot supply usage for direct calls such as compaction.
        write({ type: "direct_route", ...call });
      } else {
        pending = { call, startedAt: performance.now() };
      }
      return { model, thinkingLevel: request.thinkingLevel };
    },
  });
}
