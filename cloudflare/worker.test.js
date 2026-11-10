import test from "node:test";
import assert from "node:assert/strict";
import worker, { NewsReport } from "./worker.js";

const report = { mode: "daily", evening: "2026-11-10" };
const env = { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/test" };
function storage() {
  const items = new Map();
  return { get: async key => structuredClone(items.get(key)), put: async (key, value) => items.set(key, structuredClone(value)) };
}
const xml = "<weeklyevents><event><date>11-11-2026</date><title>Test event</title><country>USD</country><impact>High</impact><time>1:00pm</time></event></weeklyevents>";

test("delivery coalesces concurrent calls and persists dedup across restarts", async t => {
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!options?.method) return new Response(xml);
    posts++;
    assert.equal(options.redirect, "manual");
    assert.deepEqual(JSON.parse(options.body).allowed_mentions.parse, ["everyone"]);
    return Response.json({ id: "message1" });
  });
  const ctx = { storage: storage() };
  const first = new NewsReport(ctx, env);
  await Promise.all([first.deliver(report), first.deliver(report)]);
  const restarted = new NewsReport(ctx, env);
  assert.equal((await restarted.deliver(report)).status, "already-sent");
  assert.equal(posts, 1);
});

test("partial failure resumes at the next unacknowledged chunk", async t => {
  const ctx = { storage: storage() };
  await ctx.storage.put("progress", { chunks: ["one", "two"], sent: 0, completed: false });
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    sent.push(body.content);
    if (sent.length === 2) return new Response("rate limited", { status: 429 });
    if (body.content === "two") assert.deepEqual(body.allowed_mentions.parse, []);
    return Response.json({ id: "receipt" });
  });
  await assert.rejects(new NewsReport(ctx, env).deliver(report), /429/);
  await new NewsReport(ctx, env).deliver(report);
  assert.deepEqual(sent, ["one", "two", "two"]);
  assert.equal((await ctx.storage.get("progress")).completed, true);
});

test("stale feeds never send a false empty report", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(xml.replace("11-11-2026", "10-01-2026")));
  const ctx = { storage: storage() };
  await assert.rejects(new NewsReport(ctx, env).deliver(report), /No current calendar/);
  assert.equal(await ctx.storage.get("progress"), undefined);
});

test("public callers cannot send or inspect reports", async () => {
  const response = await worker.fetch(new Request("https://example.com/send", { method: "POST" }), { ADMIN_TOKEN: "private" });
  assert.equal(response.status, 401);
});

test("scheduled handler passes the intended evening to the durable report", async () => {
  let delivered;
  const bindings = { REPORTS: { idFromName: name => name, get: () => ({ deliver: async report => { delivered = report; return { status: "sent" }; } }) } };
  await worker.scheduled({ scheduledTime: Date.parse("2026-11-10T20:07:00Z") }, bindings);
  assert.deepEqual(delivered, report);
  delivered = null;
  await worker.scheduled({ scheduledTime: Date.parse("2026-11-13T20:07:00Z") }, bindings);
  assert.equal(delivered, null);
});
