import { DateTime } from "luxon";

export const ZONE = "Europe/Belgrade";

export function scheduledReport(timestamp) {
  const now = DateTime.fromMillis(timestamp, { zone: ZONE });
  if (!now.isValid || now.hour !== 21 || now.minute < 7 || [5, 6].includes(now.weekday)) return null;
  return { mode: now.weekday === 7 ? "weekly" : "daily", evening: now.toISODate() };
}

export function reportKey(report) {
  return `${report.mode}-${report.evening}`;
}

export function preparationReport(timestamp) {
  const now = DateTime.fromMillis(timestamp, { zone: ZONE });
  if (!now.isValid || now.hour < 17 || now.hour > 20 || now.minute !== 7 || [5, 6].includes(now.weekday)) return null;
  return { mode: now.weekday === 7 ? "weekly" : "daily", evening: now.toISODate() };
}
