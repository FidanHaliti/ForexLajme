import test from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { calendarFeed, MAX_CACHE_AGE } from "./feed.js";

const dates = [DateTime.fromISO("2026-12-03", { zone: "Europe/Belgrade" })];
const now = Date.parse("2026-12-02T20:07:00Z");
const events = [{ date: "12-03-2026", impact: "High", title: "Test" }];
function storage(initial) {
  const saved = new Map([["calendar", initial]]);
  return { get: async (key = "calendar") => saved.get(key), put: async (key, value) => saved.set(key, value) };
}

test("recent same-week calendar is reused without a network request", async t => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("should not fetch"); });
  const result = await calendarFeed(storage({ events, fetchedAt: now - 60000 }), dates, now);
  assert.equal(result.fallback, false);
  assert.deepEqual(result.events, events);
});

test("Retry-After stops repeated upstream requests during cooldown", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response("rate limited", { status: 429, headers: { "Retry-After": "3600" } }); });
  const store = storage();
  await assert.rejects(calendarFeed(store, dates, now), /HTTP 429/);
  await assert.rejects(calendarFeed(store, dates, now + 600000), /HTTP 429/);
  assert.equal(calls, 1);
});

test("upstream 429 uses a bounded same-week cached calendar", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("rate limited", { status: 429 }));
  const result = await calendarFeed(storage({ events, fetchedAt: now - 3600000 }), dates, now);
  assert.equal(result.fallback, true);
  assert.equal(result.fetchedAt, now - 3600000);
});

test("expired and wrong-week calendars are never used as fallback", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("unavailable", { status: 503 }));
  for (const cached of [undefined, { events, fetchedAt: now - MAX_CACHE_AGE - 1 }, { events: [{ date: "11-20-2026" }], fetchedAt: now - 3600000 }]) {
    await assert.rejects(calendarFeed(storage(cached), dates, now), /HTTP 503/);
  }
});

test("Sunday snapshot still serves Thursday evening during an upstream cooldown", async () => {
  const store = storage({ events: [{ date: "12-11-2026" }], fetchedAt: Date.parse("2026-12-06T22:47Z") });
  const evening = Date.parse("2026-12-10T20:07Z");
  await store.put("retryAt", evening + 600000);
  const friday = DateTime.fromISO("2026-12-11", { zone: "Europe/Belgrade" });
  assert.equal((await calendarFeed(store, [friday], evening)).fallback, true);
  await assert.rejects(calendarFeed(store, [friday.plus({ weeks: 1 })], evening), /429/);
});

test("successful fetch persists calendar for a later outage", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("<weeklyevents><event><date>12-03-2026</date><title>Test</title><impact>High</impact></event></weeklyevents>"));
  const store = storage();
  const fetched = await calendarFeed(store, dates, now);
  assert.equal(fetched.fallback, false);
  assert.equal((await store.get()).fetchedAt, now);
});
