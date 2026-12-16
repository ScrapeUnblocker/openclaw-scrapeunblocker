import assert from "node:assert/strict";
import { test } from "node:test";
import { callApi, describeApiError, ScrapeUnblockerError, type ApiResponse } from "../src/client.js";

const answer = (status: number, text = "", headers: Record<string, string> = {}): ApiResponse => ({
  status,
  text,
  headers: new Headers(headers),
});

test("a 429 is retried once", async () => {
  const answers = [answer(429), answer(200, "ok")];
  let calls = 0;
  const response = await callApi("/x", {}, "key", { timeoutSeconds: 60 }, async () => answers[calls++]!, 1);
  assert.equal(response.text, "ok");
  assert.equal(calls, 2);
});

test("a 429 is not retried when there is no time left for it", async () => {
  let calls = 0;
  const send = async () => (calls++, answer(429));
  assert.equal((await callApi("/x", {}, "key", { timeoutSeconds: 4 }, send, 1)).status, 429);
  assert.equal(calls, 1);
});

test("a timeout says how long we waited", async () => {
  const send = async () => {
    throw new DOMException("timed out", "TimeoutError");
  };
  await assert.rejects(
    callApi("/x", {}, "key", { timeoutSeconds: 30 }, send),
    (error) => error instanceof ScrapeUnblockerError && error.status === 504 && /within 30 s/.test(error.message),
  );
});

test("the caller's cancellation is not reported as a timeout", async () => {
  const controller = new AbortController();
  const send = async () => {
    controller.abort(new Error("stopped by the user"));
    throw new DOMException("aborted", "AbortError");
  };
  await assert.rejects(
    callApi("/x", {}, "key", { timeoutSeconds: 30, signal: controller.signal }, send),
    /stopped by the user/,
  );
});

test("errors say what to do", () => {
  const describe = (status: number, body = "", headers = {}) => describeApiError(status, new Headers(headers), body);
  assert.match(describe(400, "Missing x-scrapeunblocker-key\nSign up free"), /did not accept the API key.*Sign up free/);
  assert.match(describe(400, "example.invalid cannot be resolved"), /does not resolve/);
  assert.match(describe(400, "No exits in XX. Available: US, DE"), /Available: US, DE/);
  assert.match(describe(401), /rejected the API key/);
  assert.match(describe(402, "Plan used up"), /plan limit.*Plan used up/);
  assert.match(describe(403), /not billed/);
  assert.match(describe(403, "", { "x-su-error-code": "government_target" }), /a government site.*Retrying will not/);
  assert.match(describe(403, "", { "x-su-error-code": "key_suspended" }), /suspended/);
  assert.match(describe(523), /did not answer/);
  assert.match(describe(502, "x".repeat(1000)), /^.{0,420}$/s);
});
