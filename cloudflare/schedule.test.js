import test from "node:test";
import assert from "node:assert/strict";
import { scheduledReport, reportKey } from "./schedule.js";

test("winter daily is 21:07 Kosovo, not UTC", () => {
  assert.deepEqual(scheduledReport(Date.parse("2026-11-10T20:07:00Z")), { mode: "daily", evening: "2026-11-10" });
  assert.equal(scheduledReport(Date.parse("2026-11-10T19:07:00Z")), null);
});
test("summer uses the same local hour", () => {
  assert.equal(scheduledReport(Date.parse("2026-07-06T19:07:00Z")).mode, "daily");
  assert.equal(scheduledReport(Date.parse("2026-07-06T20:07:00Z")), null);
});
test("Sunday weekly, Friday and Saturday skipped", () => {
  assert.equal(scheduledReport(Date.parse("2026-11-08T20:07:00Z")).mode, "weekly");
  for (const date of ["2026-11-06", "2026-11-07"]) assert.equal(scheduledReport(Date.parse(`${date}T20:07:00Z`)), null);
});
test("retry keys stay stable and no after-midnight reports", () => {
  const first = scheduledReport(Date.parse("2026-11-10T20:07:00Z"));
  const retry = scheduledReport(Date.parse("2026-11-10T20:57:00Z"));
  assert.equal(reportKey(first), reportKey(retry));
  assert.equal(scheduledReport(Date.parse("2026-11-11T00:32:00Z")), null);
  assert.equal(scheduledReport(Date.parse("2026-11-10T20:06:00Z")), null);
});
test("daylight saving transition Sundays stay at 21:07 local", () => {
  assert.equal(scheduledReport(Date.parse("2026-03-29T19:07:00Z")).mode, "weekly");
  assert.equal(scheduledReport(Date.parse("2026-10-25T20:07:00Z")).mode, "weekly");
});
