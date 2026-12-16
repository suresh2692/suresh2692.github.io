# personal blog
suresh2692.github.io

## Analytics

`js/analytics.js` records each visit (time on page, scroll depth, clicks, sections viewed) and sends
it every 15 seconds to the analytics API. `insights.html` shows the totals for all visitors.

- **API:** `server/analytics-server.js` + `shared/analyticsStore.js`. Plain Node 22.13+ with no npm
  packages; data in SQLite, one row per visit, kept indefinitely.
- **Where it runs:** the home K3s server (`lenovo`), namespace `analytics`, published to the internet
  only through Tailscale Funnel at `https://lenovo.laperm-gila.ts.net`.
- **Deploy or update:** `./deploy/deploy.sh` from the Mac.
- **Run locally:** `ANALYTICS_ALLOWED_ORIGINS=http://localhost:8080 node server/analytics-server.js`,
  then point `window.ANALYTICS_ENDPOINT` at `http://localhost:4000`.

If the API is unreachable, visits made meanwhile are not counted, and the dashboard falls back to the
current browser's own visits (it says so at the top).
