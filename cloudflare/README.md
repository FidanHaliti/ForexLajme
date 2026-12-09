# ForexLajme on Cloudflare

This is an isolated Worker with its own SQLite-backed Durable Objects. It does
not use or modify any other project's database, deployment, or scheduler.

## Schedule

- Europe/Belgrade (Kosovo local time, automatically adjusts for DST).
- Sunday 21:07: next Monday-Friday weekly report.
- Monday-Thursday 21:07: tomorrow's report.
- Retries at 21:17, 21:27, 21:37, 21:47, and 21:57.
- The calendar is prefetched hourly at :07 from 17:07 through 20:07 local time.
- No Friday/Saturday sends and no reports for weekend dates.
- UTC cron includes both winter/summer hours. The local-time gate ignores the
  extra hour, and uses the scheduled timestamp rather than execution time.

Each report has its own durable record. Successful chunks are saved so retries
and overlapping invocations normally do not resend them. Discord webhooks do
not provide transactional exactly-once delivery: a network timeout after Discord
accepts a message, or a failure before the receipt is saved, can still duplicate
that chunk. No scheduler can guarantee delivery during a provider outage.

## Operations

Deployment: `npx --yes wrangler@4.160.0 deploy`

GitHub Actions runs tests and prepares the calendar independently at 11:23,
15:23, and 17:23 UTC Sunday-Thursday. This preparation only uploads the official
calendar to Cloudflare; it never posts Discord messages. It uses standard public
repository runners, no artifacts/caches, and skips if the repository is private.
The scoped `FOREX_FEED_IMPORT_TOKEN` repository secret matches the Worker's
`FEED_IMPORT_TOKEN`, which only authorizes calendar import, not sending reports.
Preparation can be delayed by GitHub; it is intentionally hours before delivery.
If all delivery attempts fail, the final 21:57 retry attempts a separate,
deduplicated Discord failure notice. This notice also depends on Discord working.
Publishing to GitHub does not automatically
deploy the Worker: run the deployment command after changes. Do not re-enable
the old GitHub sender or run `npm start` alongside Cloudflare, since those legacy
senders do not share Cloudflare's durable delivery records.

Secrets: `DISCORD_WEBHOOK_URL` and `ADMIN_TOKEN` are Worker secrets, not config.
The generated local `.cloudflare-secrets.json` contains the admin credential and
must never be committed or shared. `.env` must also remain ignored.

The `/health` endpoint is public. `/preview`, `/status`, and `POST /send` require
`Authorization: Bearer <ADMIN_TOKEN>`. Manual sends use the same durable record as
the scheduled report, so a successful manual send suppresses that evening's
automatic report. Preview fetches the live feed without sending anything.

Inspect execution results in Cloudflare > Workers & Pages > forexlajme > Logs.
A successful feed is saved in a dedicated durable record in this project's
namespace. A same-week copy younger than 60 minutes is reused; on upstream
failure, a same-week copy up to seven days old is used with an explicit timestamp
and warning in the Discord message. Expired or wrong-week copies are rejected.
The nonexistent cdn-nfs fallback hostname has been removed. Failed delivery
attempts persist a sanitized reason and timestamp accessible through `/status`.
HTTP 429 respects Retry-After (one hour by default), preventing retry bursts.
For manual recovery, authenticated `POST /calendar/import` accepts official
calendar XML retrieved by the operator, validates its week, and seeds the cache.
Never import invented or edited calendar content.
Without a usable feed or cache, the job fails instead of falsely reporting no events. Cron
configuration changes can take several minutes to propagate.

## Tests

```sh
node --test calendar.test.js discord.test.js cloudflare/schedule.test.js
node --experimental-loader ./cloudflare/test-loader.js --test cloudflare/worker.test.js
```

The second command mocks the Cloudflare runtime and all outgoing fetches. It
does not send Discord messages. Production preview/delivery must also be checked
after changes to runtime bindings or secrets.
