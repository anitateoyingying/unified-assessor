// Runs the real edge-function handler in Node with a stand-in `Deno` global and a scripted `fetch`, so every
// request path is exercised without Deno, a deployment or an AI service. Run: node --test tests/index.test.mjs
// content.ts is generated and gitignored; when it is missing it is made here from the fictional sample.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";

const CONTENT_TS = new URL("../supabase/functions/unified-assessor/content.ts", import.meta.url);
if (!existsSync(CONTENT_TS)) {
  execFileSync(process.execPath, [fileURLToPath(new URL("../tools/make-content.mjs", import.meta.url)), "--sample"], { stdio: "pipe" });
}
const { CONTENT } = await import(CONTENT_TS.href);
const { edaNumbers } = await import("../supabase/functions/unified-assessor/logic.ts");

const URL_UNDER_TEST = "https://example.test/functions/v1/unified-assessor";
const realFetch = globalThis.fetch;
let loads = 0;

// Imports a fresh copy of index.ts with the given environment and returns its handler (the one given to Deno.serve).
async function load(env) {
  let served;
  globalThis.Deno = { env: { get: (name) => env[name] }, serve: (fn) => { served = fn; } };
  const module = await import(`../supabase/functions/unified-assessor/index.ts?load=${++loads}`);
  assert.equal(module.handler, served, "the exported handler is the one that is served");
  return module.handler;
}

const ENV = { MASTER_PASSWORD: "master-pw", UNIFIED_ASSESSOR_PASSWORD: "assessor-pw", GEMINI_API_KEY: "gem-key", MISTRAL_API_KEY: "mis-key" };
const post = (body) => new Request(URL_UNDER_TEST, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

// The ids come from whatever content.ts holds, so the tests do not depend on the sample's wording.
// The last two preschool items that are not safety items: in the real content their ids differ from the numbers
// teachers see, which is what the model is given (NO) and what it answers with.
const isSafety = (item) => item.urgent === true || item.tags.quality.includes("ops-hygiene-safety-supervision") || item.tags.leg.includes("safety");
const [FINE, LOW] = CONTENT.eda.sections.flatMap((section) => section.items).filter((item) => item.levels.includes("preschool") && !isSafety(item)).slice(-2);
const NO = Object.fromEntries(edaNumbers(CONTENT, "preschool"));
const WALK = CONTENT.walkthrough.focusAreas[0].items[0];
const NOTE = "The top shelf is above the reach of the children.";
const analyseBody = (over) => ({
  password: "assessor-pw", action: "analyse", tool: "eda", lang: "en", level: "preschool", mode: "self",
  observations: [{ itemId: LOW.id, rating: 1, note: NOTE }, { itemId: FINE.id, rating: 2 }],
  ...over,
});
const REPLY = {
  strengths: [{ text: "The entrance is **in place**.", itemIds: [NO[FINE.id], "Z9"] }],
  priorities: [{
    title: "Shelves the children cannot reach", itemIds: [NO[LOW.id], NO[FINE.id], "Z9"], gap: "The top shelf is too high.", why: "Children choose for themselves.",
    actions: [{ text: "Move two trays to the bottom shelf.", who: "Class teacher", weeks: 99 }, { text: "", who: "Class teacher", weeks: 1 }],
  }],
  summary: "The shelves are the main gap.",
};
const CLEAN = {
  summary: "The shelves are the main gap.",
  strengths: [{ text: "The entrance is in place.", itemIds: [FINE.id] }],
  priorities: [{
    title: "Shelves the children cannot reach", itemIds: [LOW.id], gap: "The top shelf is too high.", why: "Children choose for themselves.",
    actions: [{ text: "Move two trays to the bottom shelf.", who: "Class teacher", weeks: 10 }],
  }],
};
const gemini = (value, status = 200) =>
  new Response(JSON.stringify(status === 200 ? { candidates: [{ content: { parts: [{ text: typeof value === "string" ? value : JSON.stringify(value) }] } }] } : { error: { message: value } }), { status });
const mistral = (value) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));

// Replaces fetch with `reply(call)` and records each call as { url, model, headers, body }.
function scriptFetch(reply) {
  const calls = [];
  globalThis.fetch = (url, init) => {
    const call = { url: String(url), model: /models\/([^:]+):/.exec(String(url))?.[1] ?? "mistral", headers: init.headers, body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    return Promise.resolve(reply(call, calls.length));
  };
  return calls;
}
const noFetch = () => scriptFetch(() => assert.fail("no AI call expected"));
const assertCors = (res) => assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

test("OPTIONS and non-POST requests are answered with CORS headers", async () => {
  const handler = await load(ENV);
  const preflight = await handler(new Request(URL_UNDER_TEST, { method: "OPTIONS" }));
  assert.equal(preflight.status, 200);
  assertCors(preflight);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /content-type/);
  const get = await handler(new Request(URL_UNDER_TEST));
  assert.equal(get.status, 405);
  assertCors(get);
});

test("unlock returns the content for either password and nothing for anything else", async () => {
  const handler = await load(ENV);
  noFetch();
  for (const password of ["master-pw", "assessor-pw"]) {
    const res = await handler(post({ password, action: "unlock" }));
    assert.equal(res.status, 200);
    assertCors(res);
    const body = await res.json();
    assert.deepEqual(body, { ok: true, content: JSON.parse(JSON.stringify(CONTENT)) });
    assert.deepEqual(Object.keys(body.content), ["eda", "walkthrough", "labels"]);
    assert.ok(body.content.eda.sections.length > 0 && body.content.walkthrough.meta.termPlan.length === 10);
    assert.ok(!JSON.stringify(body).includes('"source"'), "source fields are never served");
  }
  for (const body of [{ password: "nope", action: "unlock" }, { action: "unlock" }, { password: "", action: "unlock" }, analyseBody({ password: "master-pw " }), [], "null"]) {
    const res = await handler(post(body));
    assert.equal(res.status, 401, JSON.stringify(body));
    assertCors(res);
    assert.deepEqual(await res.json(), { error: "Incorrect password" });
  }
});

test("everything is refused when no password is configured", async () => {
  const handler = await load({ GEMINI_API_KEY: "gem-key" });
  noFetch();
  for (const password of ["", undefined, "master-pw"]) {
    assert.equal((await handler(post({ password, action: "unlock" }))).status, 401);
  }
});

test("bad JSON, unknown actions and invalid analyse requests get a 400 with a message", async () => {
  const handler = await load(ENV);
  noFetch();
  const cases = [
    ["{not json", /Invalid JSON body/],
    [{ password: "master-pw" }, /Unknown action/],
    [{ password: "master-pw", action: "verify" }, /Unknown action\. Use "unlock" or "analyse"/],
    [analyseBody({ tool: "audit" }), /Unknown tool/],
    [analyseBody({ tool: { toString: 1 } }), /Unknown tool "object"/], // not a 500: the value cannot be turned into text
    [analyseBody({ observations: [{ itemId: { toString: 1 }, rating: 0 }] }), /unknown item id "object"/],
    [analyseBody({ level: undefined }), /Choose the level/],
    [analyseBody({ observations: [] }), /1 to 200 observations/],
    [analyseBody({ observations: [{ itemId: "Z9", rating: 0 }] }), /unknown item id "Z9"/],
    [analyseBody({ observations: [{ itemId: WALK.id, rating: 0 }] }), /unknown item id/],
    [analyseBody({ observations: [{ itemId: LOW.id, rating: 1 }, { itemId: LOW.id, rating: 0 }] }), /rated more than once/],
    [analyseBody({ observations: [{ itemId: LOW.id, rating: 1, note: "x".repeat(801) }] }), /longer than 800 characters/],
    [analyseBody({ observations: [{ itemId: LOW.id, rating: 2 }, { itemId: FINE.id, rating: 2 }] }), /Nothing is rated Not yet or Partly/],
  ];
  for (const [body, expected] of cases) {
    const res = await handler(post(body));
    assert.equal(res.status, 400, JSON.stringify(body));
    assertCors(res);
    assert.match((await res.json()).error, expected);
  }
});

test("a body over 200 kB is refused before it is read in full or the password is checked", async () => {
  const handler = await load(ENV);
  noFetch();
  const big = JSON.stringify({ password: "nope", action: "unlock", filler: "x".repeat(200_001) });
  const expectTooLarge = async (res) => {
    assert.equal(res.status, 413);
    assertCors(res);
    assert.match((await res.json()).error, /too large/);
  };
  await expectTooLarge(await handler(post(big)));
  // announced by the Content-Length header: nothing is read
  let pulled = 0;
  const unread = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1)); } }, { highWaterMark: 0 });
  await expectTooLarge(await handler(new Request(URL_UNDER_TEST, { method: "POST", headers: { "content-length": String(big.length) }, body: unread, duplex: "half" })));
  assert.equal(pulled, 0);
  // no header (as with a streamed body): reading stops once the limit is passed
  let sent = 0;
  const chunk = new TextEncoder().encode("x".repeat(50_000));
  const endless = new ReadableStream({ pull(controller) { sent += 1; controller.enqueue(chunk); } });
  const streamed = new Request(URL_UNDER_TEST, { method: "POST", body: endless, duplex: "half" });
  assert.equal(streamed.headers.get("content-length"), null);
  await expectTooLarge(await handler(streamed));
  assert.ok(sent <= 7, `stopped after ${sent} chunks of 50 kB`);
  // a request inside the limit is served as before
  const ok = await handler(post({ password: "assessor-pw", action: "unlock", filler: "x".repeat(190_000) }));
  assert.equal(ok.status, 200);
});

test("analyse sends the rules as a system instruction, the record as the user turn, and returns the cleaned-up reply", async () => {
  const handler = await load(ENV);
  const calls = scriptFetch(() => gemini(REPLY));
  const named = analyseBody({ centre: "Sample Centre Bedok", className: "K1 Honesty", teachers: "Ms Tan Mei Ling", partner: "Mr Lee", date: "2027-01-12" });
  const res = await handler(post(named));
  assert.equal(res.status, 200);
  assertCors(res);
  assert.deepEqual(await res.json(), { ...CLEAN, model: "gemini-3.5-flash", fallbacksUsed: [] });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent");
  assert.equal(call.headers["x-goog-api-key"], "gem-key");
  const system = call.body.systemInstruction.parts[0].text;
  const user = call.body.contents[0].parts[0].text;
  assert.match(system, /maximum staff-to-child ratios ECDA allows/);
  assert.ok(!system.includes(NOTE) && !system.includes(LOW.text.en));
  assert.ok(user.includes(`[${NO[LOW.id]}] ${LOW.text.en}`) && user.includes(`[${NO[LOW.id]}] Partly | note: ${NOTE}`));
  assert.ok(!user.includes(`[${LOW.id}]`) && !user.includes(`[${FINE.id}]`), "the model is given the numbers teachers see, not the ids");
  assert.match(user, /----- BEGIN OBSERVATIONS [0-9a-f]{8} -----/);
  for (const name of ["Sample Centre Bedok", "K1 Honesty", "Tan Mei Ling", "Mr Lee", "2027-01-12", "assessor-pw"]) {
    assert.ok(!JSON.stringify(call.body).includes(name), `${name} must not be sent to the AI`);
  }
  assert.equal(call.body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(call.body.generationConfig.responseSchema.required, ["strengths", "priorities", "summary"]);
  assert.deepEqual(call.body.generationConfig.thinkingConfig, { thinkingLevel: "low" });
  assert.ok(call.signal instanceof AbortSignal);
});

test("a zh assessment is sent with the zh texts; a walkthrough is sent in English with each visit's level and week", async () => {
  const handler = await load(ENV);
  const calls = scriptFetch(() => gemini({ ...REPLY, priorities: [{ ...REPLY.priorities[0], itemIds: [LOW.id, WALK.id] }] }));
  assert.equal((await handler(post(analyseBody({ lang: "zh" })))).status, 200);
  assert.ok(calls[0].body.contents[0].parts[0].text.includes(`[${NO[LOW.id]}] ${LOW.text.zh}`));
  assert.match(calls[0].body.systemInstruction.parts[0].text, /Simplified Chinese as used in Singapore preschools/);

  const walkthrough = analyseBody({
    tool: "walkthrough", lang: "zh", level: undefined, mode: undefined, leaders: "Mrs Ong",
    observations: [{ itemId: WALK.id, rating: 0, note: NOTE, level: "early", week: 4, className: "PG Joy" }, { itemId: WALK.id, rating: 1, level: "preschool", week: 5 }],
  });
  const res = await handler(post(walkthrough));
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).priorities[0].itemIds, [WALK.id]);
  const user = calls[1].body.contents[0].parts[0].text;
  assert.ok(user.includes(`[${WALK.id}] ${WALK.text}`));
  assert.ok(user.includes(`[${WALK.id}] Not yet | ${CONTENT.labels.levels.early.en} | week 4 | note: ${NOTE}`));
  assert.ok(user.includes("Observed 2 times: 1 Not yet, 1 Partly, 0 Consistently."));
  assert.ok(!calls[1].body.systemInstruction.parts[0].text.includes("Simplified Chinese"));
  assert.ok(!JSON.stringify(calls[1].body).includes("PG Joy") && !JSON.stringify(calls[1].body).includes("Mrs Ong"));
});

test("a quota error moves to the next model without a retry; every key is tried", async () => {
  const handler = await load({ ...ENV, CLASS_ANALYSER_GEMINI_KEYS: "pool-1, pool-2" });
  const logged = mock.method(console, "error", () => {});
  const calls = scriptFetch((call, n) => (n <= 3 ? gemini("Quota exceeded for project 123456789012", 429) : gemini(REPLY)));
  const body = await (await handler(post(analyseBody()))).json();
  logged.mock.restore();
  assert.deepEqual(calls.map((c) => [c.model, c.headers["x-goog-api-key"]]), [
    ["gemini-3.5-flash", "pool-1"], ["gemini-3.5-flash", "pool-2"], ["gemini-3.5-flash", "gem-key"], ["gemini-3.6-flash", "pool-1"],
  ]);
  assert.equal(body.model, "gemini-3.6-flash (key 1)");
  // the caller learns which providers failed; why (the provider's own words) goes to the function log only
  assert.deepEqual(body.fallbacksUsed, [1, 2, 3].map((k) => `gemini-3.5-flash (key ${k})`));
  assert.ok(!JSON.stringify(body).includes("123456789012"));
  assert.equal(logged.mock.callCount(), 1);
  assert.match(String(logged.mock.calls[0].arguments[0]), /gemini-3\.5-flash \(key 3\): Quota exceeded for project 123456789012/);
  assert.ok(!String(logged.mock.calls[0].arguments[0]).includes(NOTE), "the observer's notes must never be logged");
});

test("an unparseable reply, or one with no valid priority, is retried once, then the next model is used", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const handler = await load(ENV);
  const noValidPriority = { ...REPLY, priorities: [{ ...REPLY.priorities[0], itemIds: [FINE.id, "Z9"] }] };
  const replies = [gemini("this is not json"), gemini(noValidPriority), gemini(REPLY)];
  const logged = mock.method(console, "error", () => {});
  const calls = scriptFetch((call, n) => {
    setImmediate(() => mock.timers.tick(1500));
    return replies[n - 1];
  });
  const body = await (await handler(post(analyseBody()))).json();
  logged.mock.restore();
  assert.deepEqual(calls.map((c) => c.model), ["gemini-3.5-flash", "gemini-3.5-flash", "gemini-3.6-flash"]);
  assert.equal(body.model, "gemini-3.6-flash");
  assert.deepEqual(body.fallbacksUsed, ["gemini-3.5-flash", "gemini-3.5-flash (retry)"]);
  assert.deepEqual(body.priorities, CLEAN.priorities);
  assert.match(String(logged.mock.calls[0].arguments[0]), /unparseable output.*\(retry\): Gemini gemini-3\.5-flash: no valid priority/);
});

test("skipProviders reaches Gemma (one plain prompt, no JSON mode) and Mistral (system + user messages)", async () => {
  const handler = await load(ENV);
  const calls = scriptFetch((call) => (call.model === "mistral" ? mistral(REPLY) : gemini(`Here it is:\n\`\`\`json\n${JSON.stringify(REPLY)}\n\`\`\``)));

  const gemma = await (await handler(post(analyseBody({ skipProviders: 9 })))).json();
  assert.equal(gemma.model, "gemma-4-26b-a4b-it");
  assert.deepEqual(gemma.priorities, CLEAN.priorities);
  assert.equal(calls[0].body.systemInstruction, undefined);
  assert.equal(calls[0].body.generationConfig.responseMimeType, undefined);
  const plain = calls[0].body.contents[0].parts[0].text;
  assert.ok(plain.includes("maximum staff-to-child ratios") && plain.includes(NOTE) && plain.includes('{"strengths":['));

  const last = await (await handler(post(analyseBody({ skipProviders: 999 })))).json();
  assert.equal(last.model, "mistral-small");
  assert.equal(last.summary, CLEAN.summary);
  const sent = calls[1];
  assert.equal(sent.url, "https://api.mistral.ai/v1/chat/completions");
  assert.equal(sent.headers.Authorization, "Bearer mis-key");
  assert.deepEqual(sent.body.messages.map((m) => m.role), ["system", "user"]);
  assert.deepEqual(sent.body.response_format, { type: "json_object" });
  assert.ok(sent.body.messages[1].content.includes(NOTE) && !sent.body.messages[0].content.includes(NOTE));
});

test("502 with the contract's message when every provider fails, and when none is configured", async () => {
  const busy = "All AI providers are busy right now. Please try again in a minute.";
  const logged = mock.method(console, "error", () => {});
  const handler = await load(ENV);
  const calls = scriptFetch((call) => (call.model === "mistral" ? new Response("{}", { status: 429 }) : gemini("Quota exceeded", 503)));
  const res = await handler(post(analyseBody()));
  assert.equal(res.status, 502);
  assertCors(res);
  const body = await res.json();
  assert.equal(body.error, busy);
  assert.equal(calls.length, 12);
  assert.equal(body.fallbacksUsed.length, 12);
  assert.ok(!JSON.stringify(body).includes("gem-key") && !JSON.stringify(body).includes("mis-key"));
  assert.ok(!JSON.stringify(body).includes("Quota exceeded"), "provider error text is not sent to the caller");
  assert.match(String(logged.mock.calls[0].arguments[0]), /Quota exceeded/);

  const unconfigured = await load({ MASTER_PASSWORD: "master-pw" });
  noFetch();
  const none = await unconfigured(post(analyseBody({ password: "master-pw" })));
  assert.equal(none.status, 502);
  assert.deepEqual(await none.json(), { error: busy, fallbacksUsed: ["no AI provider key is configured"] });
  assert.equal(logged.mock.callCount(), 2);
  assert.ok(logged.mock.calls.every((call) => !String(call.arguments[0]).includes(NOTE)), "the observer's notes must never be logged");
  logged.mock.restore();
});

test("a network failure never leaks a key and falls through to the next provider", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const handler = await load(ENV);
  const quiet = mock.method(console, "error", () => {});
  const calls = scriptFetch((call, n) => {
    setImmediate(() => mock.timers.tick(1500));
    return n <= 2 ? Promise.reject(new TypeError(`error sending request for url (${call.url})`)) : gemini(REPLY);
  });
  const body = await (await handler(post(analyseBody()))).json();
  quiet.mock.restore();
  assert.equal(calls.length, 3);
  assert.equal(body.model, "gemini-3.6-flash");
  assert.equal(body.fallbacksUsed.length, 2);
  assert.ok(!JSON.stringify(body).includes("gem-key"));
  assert.ok(!String(quiet.mock.calls[0].arguments[0]).includes("gem-key"));
});

test("a slow model that does not answer within its budget is cut off and a fast model answers", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const handler = await load(ENV);
  const models = [];
  globalThis.fetch = (url, init) => {
    const model = /models\/([^:]+):/.exec(String(url))?.[1];
    models.push(model);
    if (model.endsWith("-lite")) return Promise.resolve(gemini(JSON.stringify(REPLY)));
    return new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
      setImmediate(() => mock.timers.tick(100_000));
    });
  };
  const quiet = mock.method(console, "error", () => {});
  const res = await handler(post(analyseBody()));
  quiet.mock.restore();
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(models, ["gemini-3.5-flash", "gemini-3.5-flash-lite"]); // no retry, other slow models skipped
  assert.equal(body.model, "gemini-3.5-flash-lite");
  assert.deepEqual(body.fallbacksUsed, ["gemini-3.5-flash"]);
});

test("504 when the providers do not answer within 135 seconds", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const handler = await load(ENV);
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
    setImmediate(() => mock.timers.tick(110_000));
  });
  const quiet = mock.method(console, "error", () => {});
  const res = await handler(post(analyseBody()));
  quiet.mock.restore();
  assert.equal(res.status, 504);
  assertCors(res);
  assert.deepEqual(await res.json(), { error: "Request timed out" });
});

test("an unexpected failure still returns a JSON error with CORS headers", async () => {
  const handler = await load(ENV);
  const quiet = mock.method(console, "error", () => {});
  const res = await handler({ method: "POST" });
  quiet.mock.restore();
  assert.equal(res.status, 500);
  assertCors(res);
  assert.match((await res.json()).error, /Something went wrong/);
});
