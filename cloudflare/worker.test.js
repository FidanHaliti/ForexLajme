import test from "node:test";
import assert from "node:assert/strict";
import worker, { NewsReport } from "./worker.js";

const report = { mode: "daily", evening: "2026-11-10" };
function environment() {
  const env = { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/test" };
  const feed = new NewsReport({ storage: storage() }, env);
  env.REPORTS = { idFromName: name => name, get: () => feed };
  return env;
}
function storage() {
  const items = new Map();
  return { get: async key => structuredClone(items.get(key)), put: async (key, value) => items.set(key, structuredClone(value)) };
}
const xml = "<weeklyevents><event><date>11-11-2026</date><title>Test event</title><country>USD</country><impact>High</impact><time>1:00pm</time></event></weeklyevents>";

test("delivery coalesces concurrent calls and persists dedup across restarts", async t => {
  const env = environment();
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
  const env = environment();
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
  const env = environment();
  t.mock.method(globalThis, "fetch", async () => new Response(xml.replace("11-11-2026", "10-01-2026")));
  const ctx = { storage: storage() };
  await assert.rejects(new NewsReport(ctx, env).deliver(report), /No current calendar/);
  assert.equal(await ctx.storage.get("progress"), undefined);
  assert.match((await ctx.storage.get("attempt")).error, /invalid or stale calendar/);
});

test("preparation fetches the calendar without sending messages", async () => {
  let prepared;
  const bindings = { REPORTS: { idFromName: name => name, get: () => ({ calendar: async report => { prepared = report; return { fetchedAt: 1, fallback: false }; } }) } };
  await worker.scheduled({ scheduledTime: Date.parse("2026-11-10T18:07:00Z") }, bindings);
  assert.deepEqual(prepared, report);
});

test("public callers cannot send or inspect reports", async () => {
  const response = await worker.fetch(new Request("https://example.com/send", { method: "POST" }), { ADMIN_TOKEN: "private" });
  assert.equal(response.status, 401);
  const importer = await worker.fetch(new Request("https://example.com/send", { method: "POST", headers: { Authorization: "Bearer importer" } }), { ADMIN_TOKEN: "private", FEED_IMPORT_TOKEN: "importer" });
  assert.equal(importer.status, 401);
});

test("last failed retry sends a separate failure notice, earlier failures do not", async () => {
  const notices = [];
  const bindings = { REPORTS: { idFromName: name => name, get: name => ({ deliver: async (report, notice) => {
    if (name.startsWith("failure-")) { notices.push({ report, notice }); return; }
    throw new Error("No calendar");
  } }) } };
  await assert.rejects(worker.scheduled({ scheduledTime: Date.parse("2026-11-10T20:47:00Z") }, bindings));
  assert.equal(notices.length, 0);
  await assert.rejects(worker.scheduled({ scheduledTime: Date.parse("2026-11-10T20:57:00Z") }, bindings));
  assert.deepEqual(notices, [{ report, notice: true }]);
});

test("failure notice sends once without requiring a calendar", async t => {
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    posts++;
    assert.match(JSON.parse(options.body).content, /nuk do te thote se nuk ka lajme/);
    return Response.json({ id: "notice" });
  });
  const notice = new NewsReport({ storage: storage() }, environment());
  await notice.deliver(report, true);
  assert.equal((await notice.deliver(report, true)).status, "already-sent");
  assert.equal(posts, 1);
});

test("fallback reports disclose cached timestamp", async () => {
  const env = environment();
  env.REPORTS.get = () => ({ calendar: async () => ({ events: [{ date: "11-11-2026", title: "Test", impact: "High" }], fallback: true, fetchedAt: Date.parse("2026-11-10T16:07:00Z") }) });
  const result = await new NewsReport({ storage: storage() }, env).preview(report);
  assert.match(result.text, /Kalendari i ruajtur me 10.11.2026 17:07/);
  assert.match(result.text, /Mund te kete ndryshime/);
});

test("manual calendar recovery validates the week before saving", async () => {
  const ctx = { storage: storage() };
  const feed = new NewsReport(ctx, environment());
  await assert.rejects(feed.importCalendar(xml.replace("11-11-2026", "10-01-2026"), report), /Invalid calendar/);
  assert.equal(await ctx.storage.get("calendar"), undefined);
  assert.equal((await feed.importCalendar(xml, report)).imported, 1);
  assert.equal((await feed.calendar(report)).fallback, false);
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
