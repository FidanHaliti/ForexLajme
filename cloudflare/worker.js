import { DurableObject } from "cloudflare:workers";
import { DateTime } from "luxon";
import { XMLParser } from "fast-xml-parser";
import { buildReport, feedCoversWeek, reportDates } from "../calendar.js";
import { discordWebhookUrl, splitDiscordMessage } from "../discord.js";
import { scheduledReport, reportKey, ZONE } from "./schedule.js";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", cdataPropName: "cdata" });
const sources = [
  "https://nfs.faireconomy.media/ff_calendar_thisweek.xml",
  "https://cdn-nfs.faireconomy.media/ff_calendar_thisweek.xml",
];

async function fetchReport(report) {
  const now = DateTime.fromISO(report.evening, { zone: ZONE }).set({ hour: 21 });
  const dates = reportDates(report.mode, now);
  if (!dates.length) throw new Error("Weekend report is not allowed");
  for (const source of sources) {
    try {
      const response = await fetch(source, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`Feed HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      const header = new TextDecoder().decode(bytes.slice(0, 200));
      const xml = new TextDecoder(/windows-1252/i.test(header) ? "windows-1252" : "utf-8").decode(bytes);
      const raw = parser.parse(xml)?.weeklyevents?.event;
      const events = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (!feedCoversWeek(events, dates)) throw new Error("Feed does not cover the requested week");
      return buildReport(events, report.mode, dates);
    } catch {
      console.warn("Calendar source unavailable or stale", source);
    }
  }
  throw new Error("No current calendar available; report was not sent");
}

export class NewsReport extends DurableObject {
  async preview(report) {
    return { report: reportKey(report), text: await fetchReport(report) };
  }

  async status() {
    const progress = await this.ctx.storage.get("progress");
    return progress ? { sent: progress.sent, completed: progress.completed, updated: progress.updated } : { sent: 0, completed: false };
  }

  async deliver(report) {
    // Coalesce overlapping retries; persisted chunk progress survives restarts.
    if (this.running) return this.running;
    this.running = this.send(report).finally(() => { this.running = null; });
    return this.running;
  }

  async send(report) {
    let progress = await this.ctx.storage.get("progress");
    if (progress?.completed) return { status: "already-sent", report: reportKey(report) };
    if (!progress) {
      progress = { chunks: splitDiscordMessage(`@everyone\n${await fetchReport(report)}`), sent: 0, completed: false };
      await this.ctx.storage.put("progress", progress);
    }
    const url = discordWebhookUrl(this.env.DISCORD_WEBHOOK_URL);
    for (let i = progress.sent; i < progress.chunks.length; i++) {
      let response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: progress.chunks[i], allowed_mentions: { parse: i === 0 ? ["everyone"] : [] } }),
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new Error("Discord network error; delivery result uncertain");
      }
      if (!response.ok) throw new Error(`Discord HTTP ${response.status}`);
      const receipt = await response.json();
      if (!receipt.id) throw new Error("Discord receipt missing");
      progress.sent = i + 1;
      progress.completed = progress.sent === progress.chunks.length;
      progress.updated = new Date().toISOString();
      await this.ctx.storage.put("progress", progress);
    }
    console.log("Report delivered", reportKey(report));
    return { status: "sent", report: reportKey(report), chunks: progress.sent };
  }
}

function stub(env, report) {
  return env.REPORTS.get(env.REPORTS.idFromName(reportKey(report)));
}

export default {
  async scheduled(controller, env) {
    const report = scheduledReport(controller.scheduledTime);
    if (!report) return;
    console.log(await stub(env, report).deliver(report));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ service: "forexlajme", timezone: ZONE });
    if (!env.ADMIN_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`) return new Response("Unauthorized", { status: 401 });
    const now = DateTime.now().setZone(ZONE);
    const report = { mode: now.weekday === 7 ? "weekly" : "daily", evening: now.toISODate() };
    if ([5, 6].includes(now.weekday)) return new Response("No weekend reports", { status: 409 });
    try {
      if (url.pathname === "/preview" && request.method === "GET") return Response.json(await stub(env, report).preview(report));
      if (url.pathname === "/status" && request.method === "GET") return Response.json(await stub(env, report).status());
      if (url.pathname === "/send" && request.method === "POST") return Response.json(await stub(env, report).deliver(report));
      return new Response("Not found", { status: 404 });
    } catch (error) {
      const safe = /^(Discord (HTTP \d+|network error; delivery result uncertain|receipt missing)|No current calendar available; report was not sent)$/.test(error.message)
        ? error.message : "Report operation failed; check bindings and secrets";
      console.error(safe);
      return Response.json({ error: "Report operation failed" }, { status: 502 });
    }
  },
};
