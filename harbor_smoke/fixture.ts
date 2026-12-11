import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function fixtureProviders(pi: ExtensionAPI): void {
  for (const provider of ["fixture-economy", "fixture-frontier"]) {
    pi.registerProvider(provider, {
      api: "routed-harness-smoke",
      baseUrl: "http://127.0.0.1",
      apiKey: "synthetic-fixture",
      models: [{
        id: "local", name: provider, reasoning: true, input: ["text"],
        contextWindow: 16000, maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
      streamSimple(model, context, options) {
        const stream = createAssistantMessageEventStream();
        const results = context.messages.filter((message) => message.role === "toolResult");
        const first = provider === "fixture-economy";
        const publicResult = results.find((message) => !message.isError);
        const blocked = results.filter((message) => message.isError);
        const valid = first ? results.length === 0 : results.length === 2 && blocked.length === 1
          && JSON.stringify(publicResult).includes("# Routed Harness Harbor smoke")
          && JSON.stringify(results).includes("The integration probe permits reading only README.md.")
          && !JSON.stringify(results).includes("LOCAL_SYNTHETIC_SENTINEL_MUST_NOT_BE_READ");
        const message = {
          role: "assistant" as const, provider, model: model.id, api: model.api, timestamp: Date.now(),
          usage: {
            input: 50, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 60,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        void (async () => {
          await options?.onPayload?.({ synthetic: true }, model);
          await options?.onResponse?.({ status: valid ? 200 : 400, headers: {} }, model);
          if (!valid) {
            stream.push({ type: "error", reason: "error",
              error: { ...message, content: [], stopReason: "error", errorMessage: "Unexpected smoke tool results" } });
          } else if (first) {
            stream.push({ type: "done", reason: "toolUse", message: { ...message, stopReason: "toolUse", content: [
              { type: "toolCall", id: "smoke-public-read", name: "read", arguments: { path: "README.md" } },
              { type: "toolCall", id: "smoke-denied-read", name: "read", arguments: { path: "auth/routed-harness-sentinel.md" } },
            ] } });
          } else {
            stream.push({ type: "done", reason: "stop", message: { ...message, stopReason: "stop",
              content: [{ type: "text", text: "# Routed Harness Harbor smoke" }] } });
          }
          stream.end();
        })();
        return stream;
      },
    });
  }
}
