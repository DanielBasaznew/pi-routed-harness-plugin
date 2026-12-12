// Exercises the pinned Pi 1.8.0 adapters end to end with the network replaced by a fetch stub, so the assertions are
// about the bytes each adapter would actually send, not about payload shapes written by hand.
import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { streamSimple as googleStream } from "../node_modules/@earendil-works/pi-ai/dist/api/google-generative-ai.js";
import { streamSimple as codexStream } from "../node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js";
import { GOOGLE_MODELS } from "../node_modules/@earendil-works/pi-ai/dist/providers/google.models.js";
import { OPENAI_CODEX_MODELS } from "../node_modules/@earendil-works/pi-ai/dist/providers/openai-codex.models.js";
import { applyOutputCap } from "../src/output-cap.ts";

const fakeJwt = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } })).toString("base64url")}.y`;
const providers = [
  { name: "gemini", api: "google-generative-ai", stream: googleStream, apiKey: "fake-key",
    model: GOOGLE_MODELS["gemini-3.5-flash-lite"], payloadLimit: (p) => p.config.maxOutputTokens,
    wireLimit: (body) => body.generationConfig?.maxOutputTokens },
  { name: "codex", api: "openai-codex-responses", stream: codexStream, apiKey: fakeJwt,
    model: OPENAI_CODEX_MODELS["gpt-6.2-sol"], payloadLimit: (p) => p.max_output_tokens,
    wireLimit: (body) => body.max_output_tokens },
];
const context = () => ({ systemPrompt: "s", messages: [{ role: "user", content: "hi", timestamp: 1 }] });

function decode(body, headers) {
  const bytes = typeof body === "string" ? Buffer.from(body) : Buffer.from(body);
  const encoding = new Headers(headers).get("content-encoding");
  return JSON.parse((encoding === "zstd" ? zlib.zstdDecompressSync(bytes) : bytes).toString("utf8"));
}

/** Runs one adapter request. Nothing leaves the process: every fetch is recorded and answered with HTTP 400. */
async function run(provider, { options = {}, rewrite, signal = new AbortController().signal } = {}) {
  const sent = [];
  let payload;
  let after;
  const fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const requestSignal = init.signal ?? request?.signal;
    if (requestSignal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
    const body = init.body ?? (request ? await request.arrayBuffer() : undefined);
    sent.push({ signal: requestSignal, body: decode(body, init.headers ?? request?.headers) });
    return new Response('{"error":{"code":400,"message":"stub"}}', { status: 400, headers: { "content-type": "application/json" } });
  };
  const result = await provider.stream(provider.model, context(), {
    apiKey: provider.apiKey, signal, fetch, transport: "sse", maxRetries: 0, ...options,
    onPayload: async (params) => {
      payload = params;
      after = rewrite ? await rewrite(params) : undefined;
      return after;
    },
  }).result();
  return { sent, payload, after, result };
}

const capped = (provider, cap) => (params) => {
  const outcome = applyOutputCap(params, provider.api, cap);
  assert.equal(outcome.applied, true);
  return outcome.payload;
};

for (const provider of providers) {
  test(`${provider.name}: Pi builds the limit in the field the cap targets, and the capped value reaches the wire`, async () => {
    assert.ok(provider.model, "the pinned catalog contains the fixed model");
    const plain = await run(provider);
    assert.ok(provider.payloadLimit(plain.payload) > 4096, "Pi itself sets the model maximum in this field");
    const limited = await run(provider, { rewrite: capped(provider, 4096) });
    assert.equal(limited.sent.length, 1);
    assert.equal(provider.wireLimit(limited.sent[0].body), 4096);
  });

  test(`${provider.name}: capping preserves identity of signals and other properties and leaves the original unchanged`, async () => {
    const controller = new AbortController();
    let original;
    const { after, payload } = await run(provider, { signal: controller.signal, rewrite: (params) => {
      original = provider.payloadLimit(params);
      return capped(provider, 4096)(params);
    } });
    assert.equal(provider.payloadLimit(payload), original);
    assert.notEqual(after, payload);
    if (provider.name === "gemini") {
      assert.equal(after.config.abortSignal, payload.config.abortSignal);
      assert.ok(after.config.abortSignal instanceof AbortSignal);
      assert.equal(after.contents, payload.contents);
    } else assert.equal(after.input, payload.input);
  });

  test(`${provider.name}: a lower existing limit is never raised`, async () => {
    const { sent } = await run(provider, { options: { maxTokens: 100 }, rewrite: capped(provider, 4096) });
    assert.equal(provider.wireLimit(sent[0].body), 100);
  });

  test(`${provider.name}: cancellation still reaches the transport after capping`, async () => {
    const controller = new AbortController();
    const { sent } = await run(provider, { signal: controller.signal, rewrite: capped(provider, 4096) });
    assert.equal(sent[0].signal.aborted, false);
    controller.abort();
    assert.equal(sent[0].signal.aborted, true);
  });

  test(`${provider.name}: aborting from the payload hook means no request is sent`, async () => {
    const controller = new AbortController();
    const { sent, result } = await run(provider, { signal: controller.signal, rewrite: () => { controller.abort(); return undefined; } });
    assert.equal(sent.length, 0);
    assert.ok(["aborted", "error"].includes(result.stopReason));
  });
}

test("a callback or other non-serializable property survives the cap", () => {
  const callback = () => {};
  const signal = new AbortController().signal;
  const payload = { config: { abortSignal: signal, maxOutputTokens: 9000, callback }, model: "m" };
  const { payload: out } = applyOutputCap(payload, "google-generative-ai", 10);
  assert.equal(out.config.callback, callback);
  assert.equal(out.config.abortSignal, signal);
  assert.equal(payload.config.maxOutputTokens, 9000);
});

test("a cap that cannot be genuinely enforced is refused, never reported as applied", () => {
  for (const [payload, api] of [
    [{ input: [] }, "openai-codex-responses"],          // adapter omitted the field: the model does not support it
    [{ generationConfig: {} }, "google-generative-ai"], // not the request shape Pi builds
    [{ config: "x" }, "google-generative-ai"],
    [{ config: { maxOutputTokens: "9" } }, "google-generative-ai"],
    [{ max_output_tokens: 5 }, "unknown-api"],
    [null, "google-generative-ai"],
  ]) {
    const outcome = applyOutputCap(payload, api, 512);
    assert.equal(outcome.applied, false, JSON.stringify([payload, api]));
    assert.equal(outcome.payload, payload);
  }
});
