# ForexLajme on Cloudflare

This is an isolated Worker with its own SQLite-backed Durable Objects. It does
not use or modify any other project's database, deployment, or scheduler.

## Schedule

- Europe/Belgrade (Kosovo local time, automatically adjusts for DST).
- Sunday 21:07: next Monday-Friday weekly report.
- Monday-Thursday 21:07: tomorrow's report.
- Retries at 21:17, 21:27, 21:37, 21:47, and 21:57.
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

GitHub Actions now runs tests only. Publishing to GitHub does not automatically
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
A stale/unavailable feed fails instead of falsely reporting no events. Cron
configuration changes can take several minutes to propagate.

## Tests

```sh
node --test calendar.test.js discord.test.js cloudflare/schedule.test.js
node --experimental-loader ./cloudflare/test-loader.js --test cloudflare/worker.test.js
```

The second command mocks the Cloudflare runtime and all outgoing fetches. It
does not send Discord messages. Production preview/delivery must also be checked
after changes to runtime bindings or secrets.
