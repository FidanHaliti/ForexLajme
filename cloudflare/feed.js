import { XMLParser } from "fast-xml-parser";
import { feedCoversWeek } from "../calendar.js";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", cdataPropName: "cdata" });
// Sunday's verified calendar can back all five trading days, but never another week.
export const MAX_CACHE_AGE = 7 * 24 * 60 * 60 * 1000;
const FRESH_AGE = 60 * 60 * 1000;
const SOURCE = "https://nfs.faireconomy.media/ff_calendar_thisweek.xml";

export function parseCalendar(xml, dates) {
  const raw = parser.parse(xml)?.weeklyevents?.event;
  const events = Array.isArray(raw) ? raw : raw ? [raw] : [];
  if (!feedCoversWeek(events, dates)) throw new Error("Invalid calendar for requested week");
  return events;
}

export async function calendarFeed(storage, dates, now = Date.now()) {
  const cached = await storage.get("calendar");
  const usable = cached && now >= cached.fetchedAt && now - cached.fetchedAt <= MAX_CACHE_AGE && feedCoversWeek(cached.events, dates);
  if (usable && now - cached.fetchedAt < FRESH_AGE) return { ...cached, fallback: false };
  const retryAt = await storage.get("retryAt");
  if (retryAt > now) {
    if (usable) return { ...cached, fallback: true };
    throw new Error("No current calendar available (HTTP 429); report was not sent");
  }
  let reason = "network or timeout";
  try {
    const response = await fetch(SOURCE, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
      reason = `HTTP ${response.status}`;
      if (response.status === 429) {
        const header = response.headers.get("Retry-After");
        const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
        await storage.put("retryAt", now + (Number.isFinite(delay) && delay > 0 ? delay : 3600000));
      }
      throw new Error(reason);
    }
    const bytes = await response.arrayBuffer();
    const header = new TextDecoder().decode(bytes.slice(0, 200));
    const xml = new TextDecoder(/windows-1252/i.test(header) ? "windows-1252" : "utf-8").decode(bytes);
    reason = "invalid or stale calendar";
    const events = parseCalendar(xml, dates);
    const result = { events, fetchedAt: now };
    await storage.put("calendar", result);
    return { ...result, fallback: false };
  } catch {
    console.warn(`Calendar fetch failed: ${reason}`);
    if (usable) return { ...cached, fallback: true };
    throw new Error(`No current calendar available (${reason}); report was not sent`);
  }
}
