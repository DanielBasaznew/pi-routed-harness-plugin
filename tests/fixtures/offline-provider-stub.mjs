// Preloaded into a real Pi process: replaces fetch so no byte can leave, records each outbound provider request and
// answers with minimal scripted streams. Gemini: one task_read tool call (OFFLINE_STUB_READ_PATH), then a final answer. Codex: a final answer.
import { appendFileSync } from "node:fs";
import zlib from "node:zlib";

const log = process.env.OFFLINE_STUB_LOG;
let geminiCalls = 0;
const sse = (events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  { status: 200, headers: { "content-type": "text/event-stream" } });

const stub = async (input, init = {}) => {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : String(input));
  if ((init.signal ?? request?.signal)?.aborted) throw new DOMException("This operation was aborted", "AbortError");
  let bytes = Buffer.from(init.body ?? (request ? await request.arrayBuffer() : ""));
  if (new Headers(init.headers ?? request?.headers).get("content-encoding") === "zstd") bytes = zlib.zstdDecompressSync(bytes);
  appendFileSync(log, `${JSON.stringify({ host: url.hostname, body: JSON.parse(bytes.toString("utf8") || "null") })}\n`);
  if (url.hostname === "generativelanguage.googleapis.com") {
    const first = geminiCalls++ === 0;
    const part = first
      ? { functionCall: { name: "task_read", args: { path: process.env.OFFLINE_STUB_READ_PATH ?? "app/planner.mjs" } }, thoughtSignature: "b2ZmbGluZS1zaWduYXR1cmU=" }
      : { text: "Done." };
    return sse([{ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 12, totalTokenCount: 912 }, responseId: `offline-${geminiCalls}` }]);
  }
  if (url.hostname === "chatgpt.com") {
    const item = { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Done.", annotations: [] }] };
    return sse([
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Done." },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "resp_1", status: "completed",
        usage: { input_tokens: 900, output_tokens: 5, total_tokens: 905, input_tokens_details: { cached_tokens: 0 } } } },
    ]);
  }
  throw new Error(`offline stub refused a request to ${url.hostname}`);
};
// Pi installs its own fetch at startup; ignore that assignment so every provider request still lands here.
Object.defineProperty(globalThis, "fetch", { get: () => stub, set: () => {}, configurable: false });
