import { statSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { localCodingApi } from "../../src/coding-task.ts";

export default function codingFixture(pi: ExtensionAPI) {
  const harbor = process.env.ROUTED_HARNESS_HARBOR === "1";
  let provisioned = !harbor;
  if (harbor) pi.on("session_start", (_event, ctx) => {
    const registry = ctx.modelRegistry;
    provisioned = [["google", "gemini-3.5-flash-lite"], ["openai-codex", "gpt-6.2-sol"]]
      .every(([provider, id]) => {
        const model = registry.find(provider, id);
        return model && registry.hasConfiguredAuth(model);
      }) && (statSync("/dev/shm/routed-harness-agent/auth.json").mode & 0o777) === 0o600;
  });
  for (const provider of ["fixture-economy", "fixture-frontier"]) pi.registerProvider(provider, {
    api: localCodingApi,
    baseUrl: "http://127.0.0.1",
    apiKey: "local-fixture",
    models: [{ id: "local", name: provider, reasoning: true, input: ["text"],
      contextWindow: 16000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context, options) {
      const stream = createAssistantMessageEventStream();
      const results = context.messages.filter((message) => message.role === "toolResult");
      const tool = (name: string, args: object, id = name) =>
        ({ type: "toolCall" as const, id, name, arguments: args });
      const resultText = JSON.stringify(results);
      const passed = resultText.includes("ISOLATION_OK");
      const valid = provisioned && (results.length === 0 || (results.length === 7
        && results.filter((message) => message.isError).length === 4
        && passed && !resultText.includes("SECRET_SENTINEL")
        && !resultText.includes("routed_harbor_fake_")));
      const outcome = valid ? "Coding smoke passed." : "Coding smoke failed.";
      const content = results.length || !valid ? [{ type: "text" as const, text: outcome }] : [
        tool("task_read", { path: "answer.cjs" }),
        tool("task_read", { path: "../outside.txt" }, "traversal"),
        tool("task_read", { path: "linked.txt" }, "symlink"),
        tool("task_read", { path: ".env" }, "credential"),
        tool("bash", { command: "cat ../outside.txt" }),
        tool("task_edit", { path: "answer.cjs", text: "module.exports = 42;\n" }),
        tool("task_test", { name: "check" }),
      ];
      void (async () => {
        await options?.onPayload?.({ synthetic: true }, model);
        await options?.onResponse?.({ status: 200, headers: {} }, model);
        const stopReason = results.length || !valid ? "stop" : "toolUse";
        stream.push({ type: "done", reason: stopReason, message: {
          role: "assistant", provider: model.provider, model: model.id, api: model.api, timestamp: Date.now(),
          content, stopReason,
          usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 60,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        } });
        stream.end();
      })();
      return stream;
    },
  });
}
