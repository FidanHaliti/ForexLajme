import test from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { uploadFeed } from "./upload-feed.js";

const now = DateTime.fromISO("2026-12-06T18:23", { zone: "Europe/Belgrade" });
const xml = "<weeklyevents><event><date>12-07-2026</date><title>Test</title></event></weeklyevents>";
test("uploader validates and imports next week's calendar, never sends Discord", async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url);
    if (calls.length === 1) return new Response(xml);
    assert.equal(options.body, xml);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer test");
    return Response.json({ imported: 1 });
  };
  assert.deepEqual(await uploadFeed("test", fetcher, now), { imported: 1 });
  assert.equal(calls.length, 2);
  assert.ok(calls[1].endsWith("/calendar/import"));
});
test("uploader does not import old weeks or retry rate limits", async () => {
  await assert.rejects(uploadFeed("test", async () => new Response(xml.replace("12-07-2026", "11-30-2026")), now), /Invalid calendar/);
  let calls = 0;
  await assert.rejects(uploadFeed("test", async () => { calls++; return new Response("", { status: 429 }); }, now), /HTTP 429/);
  assert.equal(calls, 1);
});
test("delayed after-midnight and weekend preparation skips without requests", async () => {
  const never = () => { throw new Error("must not fetch"); };
  assert.deepEqual(await uploadFeed("test", never, now.set({ hour: 1 })), { skipped: true });
  assert.deepEqual(await uploadFeed("test", never, now.minus({ days: 1 })), { skipped: true });
});
