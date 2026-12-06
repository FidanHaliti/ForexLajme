import { DurableObject } from "cloudflare:workers";
import { DateTime } from "luxon";
import { buildReport, reportDates } from "../calendar.js";
import { discordWebhookUrl, splitDiscordMessage } from "../discord.js";
import { scheduledReport, preparationReport, reportKey, ZONE } from "./schedule.js";
import { calendarFeed, parseCalendar } from "./feed.js";

function datesFor(report) {
  const now = DateTime.fromISO(report.evening, { zone: ZONE }).set({ hour: 21 });
  const dates = reportDates(report.mode, now);
  if (!dates.length) throw new Error("Weekend report is not allowed");
  return dates;
}

function feedStub(env) {
  return env.REPORTS.get(env.REPORTS.idFromName("calendar-cache-v1"));
}

async function fetchReport(report, env) {
  const feed = await feedStub(env).calendar(report);
  const text = buildReport(feed.events, report.mode, datesFor(report));
  const warning = feed.fallback
    ? `\n\nKalendari i ruajtur me ${DateTime.fromMillis(feed.fetchedAt, { zone: ZONE }).toFormat("dd.MM.yyyy HH:mm")}; burimi aktualisht nuk pergjigjet. Mund te kete ndryshime.`
    : "";
  return text + warning;
}

export class NewsReport extends DurableObject {
  async importCalendar(xml, report) {
    const events = parseCalendar(xml, datesFor(report));
    await this.ctx.storage.put("calendar", { events, fetchedAt: Date.now() });
    return { imported: events.length };
  }

  async calendar(report) {
    if (this.loading) return this.loading;
    this.loading = calendarFeed(this.ctx.storage, datesFor(report)).finally(() => { this.loading = null; });
    return this.loading;
  }

  async preview(report) {
    return { report: reportKey(report), text: await fetchReport(report, this.env) };
  }

  async status() {
    const progress = await this.ctx.storage.get("progress");
    const attempt = await this.ctx.storage.get("attempt");
    return { ...(progress ? { sent: progress.sent, completed: progress.completed, updated: progress.updated } : { sent: 0, completed: false }), attempt };
  }

  async deliver(report, notice = false) {
    // Coalesce overlapping retries; persisted chunk progress survives restarts.
    if (this.running) return this.running;
    this.running = this.send(report, notice).catch(async error => {
      const reason = safeError(error);
      await this.ctx.storage.put("attempt", { at: new Date().toISOString(), error: reason });
      throw new Error(reason);
    }).finally(() => { this.running = null; });
    return this.running;
  }

  async send(report, notice = false) {
    let progress = await this.ctx.storage.get("progress");
    if (progress?.completed) return { status: "already-sent", report: reportKey(report) };
    if (!progress) {
      const text = notice
        ? `**Raporti i lajmeve nuk u dergua - ${report.evening}**\nKalendari ose dergimi deshtoi pas riprovimeve. Kjo nuk do te thote se nuk ka lajme. Nevojitet kontroll i sherbimit.`
        : await fetchReport(report, this.env);
      progress = { chunks: splitDiscordMessage(`@everyone\n${text}`), sent: 0, completed: false };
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
    await this.ctx.storage.put("attempt", { at: new Date().toISOString(), error: null });
    return { status: "sent", report: reportKey(report), chunks: progress.sent };
  }
}

function stub(env, report) {
  return env.REPORTS.get(env.REPORTS.idFromName(reportKey(report)));
}

function safeError(error) {
  return /^(Discord (HTTP \d+|network error; delivery result uncertain|receipt missing)|No current calendar available \((HTTP \d+|network or timeout|invalid or stale calendar)\); report was not sent)$/.test(error.message)
    ? error.message : "Report operation failed; check bindings and secrets";
}

export default {
  async scheduled(controller, env) {
    const report = scheduledReport(controller.scheduledTime);
    if (!report) {
      const preparation = preparationReport(controller.scheduledTime);
      if (preparation) {
        const feed = await feedStub(env).calendar(preparation);
        console.log("Calendar prepared", { fetchedAt: feed.fetchedAt, fallback: feed.fallback });
      }
      return;
    }
    try {
      console.log(await stub(env, report).deliver(report));
    } catch (error) {
      if (new Date(controller.scheduledTime).getUTCMinutes() === 57) {
        const notice = env.REPORTS.get(env.REPORTS.idFromName(`failure-${reportKey(report)}`));
        await notice.deliver(report, true);
      }
      throw error;
    }
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ service: "forexlajme", timezone: ZONE });
    const auth = request.headers.get("Authorization");
    const admin = env.ADMIN_TOKEN && auth === `Bearer ${env.ADMIN_TOKEN}`;
    const importer = url.pathname === "/calendar/import" && env.FEED_IMPORT_TOKEN && auth === `Bearer ${env.FEED_IMPORT_TOKEN}`;
    if (!admin && !importer) return new Response("Unauthorized", { status: 401 });
    const now = DateTime.now().setZone(ZONE);
    const report = { mode: now.weekday === 7 ? "weekly" : "daily", evening: now.toISODate() };
    if ([5, 6].includes(now.weekday)) return new Response("No weekend reports", { status: 409 });
    try {
      if (url.pathname === "/calendar/import" && request.method === "POST") {
        const xml = await request.text();
        if (xml.length > 1000000) return new Response("Calendar too large", { status: 413 });
        return Response.json(await feedStub(env).importCalendar(xml, report));
      }
      if (url.pathname === "/preview" && request.method === "GET") return Response.json(await stub(env, report).preview(report));
      if (url.pathname === "/status" && request.method === "GET") return Response.json(await stub(env, report).status());
      if (url.pathname === "/send" && request.method === "POST") return Response.json(await stub(env, report).deliver(report));
      return new Response("Not found", { status: 404 });
    } catch (error) {
      const safe = safeError(error);
      console.error(safe);
      return Response.json({ error: "Report operation failed" }, { status: 502 });
    }
  },
};
