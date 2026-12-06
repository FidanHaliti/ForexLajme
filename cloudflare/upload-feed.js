import { DateTime } from "luxon";
import { pathToFileURL } from "node:url";
import { reportDates } from "../calendar.js";
import { parseCalendar } from "./feed.js";

export async function uploadFeed(token, fetcher = fetch, now = DateTime.now().setZone("Europe/Belgrade")) {
  if ([5, 6].includes(now.weekday) || now.hour < 10) return { skipped: true };
  if (!token) throw new Error("FEED_IMPORT_TOKEN is missing");
  const response = await fetcher("https://nfs.faireconomy.media/ff_calendar_thisweek.xml", { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Calendar HTTP ${response.status}; no immediate retries`);
  const bytes = await response.arrayBuffer();
  const head = new TextDecoder().decode(bytes.slice(0, 200));
  const xml = new TextDecoder(/windows-1252/i.test(head) ? "windows-1252" : "utf-8").decode(bytes);
  parseCalendar(xml, reportDates(now.weekday === 7 ? "weekly" : "daily", now));
  const result = await fetcher("https://forexlajme.forexlajme.workers.dev/calendar/import", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/xml" }, body: xml,
  });
  if (!result.ok) throw new Error(`Calendar import HTTP ${result.status}`);
  return result.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await uploadFeed(process.env.FEED_IMPORT_TOKEN)); }
  catch (error) {
    console.error(/^(Calendar |Invalid calendar|FEED_IMPORT_TOKEN)/.test(error.message) ? error.message : "Calendar upload failed (network or timeout)");
    process.exitCode = 1;
  }
}
