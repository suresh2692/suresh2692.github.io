# UI and analytics dashboard plan

Status: draft plan, nothing implemented yet. Written 17 Dec 2026 against branch `persistent-analytics`
(already merged to `master` as PR #4, so it is what the live site runs).

Scope: the portfolio pages (`index.html`, `styles.css`, `script.js`), the visit tracker
(`js/analytics.js`), the dashboard (`insights.html`) and the analytics API
(`server/analytics-server.js`, `shared/analyticsStore.js`).

How the findings were checked: by reading the code, plus a throwaway copy of the site served
locally with a seeded SQLite DB and measured in headless Chrome at 360, 390, 414, 480, 768 and
1440 px wide. A few read-only requests to the live API's `/health` and `/metrics` showed the real
data shape. The repo was not changed.

Effort key: **S** under 1 h · **M** 2–4 h · **L** about a day · **XL** 2+ days.

## Preview (for review before approval)

The local branch `ui-redesign-preview` has a clickable version of the design. It isn't pushed
and isn't deployed.

- Run `python3 -m http.server 8600 --bind 127.0.0.1` in the repo, then open
  `http://localhost:8600/_preview/`.
  - It shows phone and desktop frames side by side.
  - The style switch flips between "full neo-brutal" and "brutal-lite" (open question 2).
  - The state switch shows every dashboard state: data, few visits, empty, loading, offline
    with a snapshot, offline without one.
- Pages: `index.html` (redesign) and `insights.html?mock` (dashboard on invented sample data, with
  a "sample data" flag). Plain `insights.html` calls the real API's `/v2/summary`. That endpoint
  doesn't exist yet, so the page shows the offline state.
- Done in the preview:
  - Phase 0 layout and content fixes.
  - Phase 1 design (tokens, nav, hero, writing, contact, footer, accessibility).
  - The Phase 3 dashboard UI, with Chart.js replaced by `js/charts.js`.
- Built since (19 Dec), on the same branch:
  - `GET /v2/summary` (`shared/summaryV2.js`, tests in `test/summaryV2.test.js`, `npm test`).
    It's tested against a copy of the live database, through a local API on port 4100.
  - Tracker additions: the referrer's hostname only, the `data-track` key of clicked post and
    contact links, and a Brave flag. Visits from before these were added are matched by link
    text, and their source counts as unknown, not direct.
  - Known bots (including headless browsers) are left out.
  - `deploy.sh` now updates the code ConfigMap before the Deployment, and `analytics.yaml`
    carries the live hardening (CPU cap, `analytics-lockdown`) from the analytics-hardening
    branch.
- Not done yet: the rest of the tracker fixes (section time while the tab is hidden, the AES
  rewrite on every click, CryptoJS), and a way to leave out your own visits.
- `_preview/` is skipped by Jekyll, so GitHub Pages would never serve it. Delete it before merging
  anyway.

---

## 1. Current state

### What exists

- **Homepage:** a single page with a fixed nav, a giant name heading, a bio card with four focus pills
  and a "View Insights" button, a "Medium Blogs" grid of 6 cards (rendered by `script.js` from a
  hard-coded array), six contact tiles and a footer quote.
- **Style:** half neo-brutal and half soft UI. The brutal half: heavy uppercase type, black rules
  under section titles, a 4 px black footer rule. The soft half: 18–32 px radii, blurred drop
  shadows, radial-gradient and blur-glow backgrounds, gradient app-icon tiles, `backdrop-filter`
  on the nav.
- **Tracker:** `js/analytics.js` records each page load as one "session": visible time, maximum
  scroll depth, up to 100 clicks (tag name, first 60 characters of the clicked text, viewport x/y),
  time per section, and user agent, window size, language and platform. Every 15 s, on hide and on
  unload, it posts the whole snapshot to the API. It also keeps the last 100 snapshots in
  localStorage, AES-encrypted with CryptoJS using a key that sits in the public source.
- **API:** plain Node with `node:sqlite`, one row per visit, upserted by session ID. `GET /metrics`
  returns all-time aggregates plus a 7-day hourly `timeline` and an all-time `daily` series, and
  caches the result for 30 s.
- **Dashboard:** `insights.html` shows 6 KPI cards (total sessions, average time, average scroll,
  total clicks, most engaged section, peak hour) and 4 Chart.js charts (screen resolutions, section
  seconds, a click-label doughnut titled "heatmap", and a "weekly timeline"). If the API fails it
  falls back to the current browser's localStorage history.
- **Live data today:** 8 visits since 16 Dec 2026, probably including your own test visits (the top
  clicks are "View Insights" and "Insights").

### Pain points, ranked

Bugs come first; each was reproduced.

| # | Problem | Where | Effect |
|---|---------|-------|--------|
| P1 | **Timeline chart is not in time order.** The peak-hour code sorts `timelineEntries` in place by count. The later date sort compares `new Date("2026-12-17T10")`, which is `Invalid Date`, so the comparator returns `NaN` and nothing moves. | `insights.html:219`, `:275` | The "Weekly Activity Timeline" is really sorted by session count, descending. Its x-axis reads "Thu 3 pm, Fri 1 pm, Wed 3 pm…". |
| P2 | **Section time keeps counting while the tab is hidden.** `recordSectionTime()` uses wall-clock time since the section was entered. Hiding the tab doesn't pause it, and the 15 s interval keeps adding to it. | `js/analytics.js:96-103`, `:128-136`, `:228` | Live data shows `contact` with 6,269 s of section time, against about 88 s of visible time across all 8 visits. "Most engaged section" and the section chart are meaningless today. |
| P3 | **Nav runs off the left edge on phones.** `justify-content: flex-end` with no wrap pushes the overflow to the left, where you can't scroll to it. | `styles.css:44-53` | "Projects" sits at x = −157 px at 360 px wide and −37 px at 480 px; "About" is also cut at 360 px. These links can't be reached on phones. |
| P4 | **Dashboard is wider than a phone.** The grid uses `minmax(400px, 1fr)`. | `insights.html:14` | At 360 and 390 px the layout viewport grows to about 425 px, so phones shrink the whole page or scroll sideways. |
| P5 | **Fallback data looks real.** When the API is unreachable, the dashboard shows this browser's own visits at full size, in the same KPI style. The only warning is a small grey line with 2.85:1 contrast. | `insights.html:301-305` | Looks like a real (tiny) audience. If the browser has no local data, the message turns into "Interact with the main site first!", which talks to the developer rather than a visitor. |
| P6 | **No loading state and no timeout.** KPIs start as a literal `0`, `0s` and `0%`, and `fetch` has no timeout. | `insights.html:82-104`, `:192` | Fake zeros show while the home server answers through Funnel. If the request hangs, they stay. |
| P7 | **Chart.js isn't pinned.** It loads `cdn.jsdelivr.net/npm/chart.js` with no version and no SRI. Today that resolves to 4.6.3, 75 KB gzipped. | `insights.html:8` | A future major release can break the dashboard without any change in the repo, and the file is integrity-unchecked third-party code. |
| P8 | **Charts answer the wrong questions.** Raw window sizes (`1728x965`) give a high-cardinality, unsorted bar chart that isn't about devices or browsers despite its title. The "heatmap" is a 10-colour doughnut of `TAG (text)` labels, and the same card is split across `SPAN (…)` and `A (…)`. Section bars sum seconds. The API's `daily` series is never shown. | `insights.html:229-289` | The page can't answer what an owner wants to know: are visits growing, where do they come from, which posts and contact links get clicked. |
| P9 | **Times are labelled IST but bucketed by UTC hour.** IST is UTC+5:30, so every label is 30 minutes off. | `insights.html:174`, `shared/analyticsStore.js:189-191` | "Thu 3 pm" really means 3:30–4:30 pm. |
| P10 | **Contrast failures.** | `styles.css:142` (contact labels, 3.36:1), `insights.html:41` (`.metric-subtle` #999, 2.85:1), `#ED1566` as text (4.29:1) | All fail WCAG AA for small text. The 2.85:1 line is the one carrying the API status message. |
| P11 | **Content inconsistencies.** "curently" is a typo. The heading says "Lead AI Engineer", the bio says "Lead Data Scientist". The nav says "Projects" but the section is "Medium Blogs", and the nav order (Projects, About, Contact) doesn't match the page order (About, Blogs, Contact). Four of the six posts have no real cover: three share a 50×50 placeholder, and "Simplified Debugging…" points at Medium's default avatar silhouette. Gravatar uses `http://`. "Twitter" sits next to an X logo. | `index.html` | Reads as unfinished. |
| P12 | **Hover-only affordances.** Blog thumbnails appear only on hover, so touch users never see them. The bio card, which isn't interactive, lifts and scales under the cursor while you read it. The pills animate like buttons but aren't links. | `styles.css:250-282`, `:298-314`, `:431-456` | Motion without meaning. Touch users miss the images. |
| P13 | **Dead and duplicated CSS.** `.projects-grid`'s "2 columns" rule loses to `.content-grid` (same specificity, declared later), so desktop gets 4 columns. `.works-at`, `.separator`, `.highlight-link`, `.link-item`, `.contact-card .value` and `.charts-grid` are unused. The dashboard's styles are an inline `<style>` block. | `styles.css:98`, `:387`; `insights.html:11-65` | Harder to restyle consistently. |
| P14 | **Tracker costs and fragility.** Every click decrypts, re-encrypts and rewrites up to 100 stored sessions (main-thread AES, and a localStorage quota risk). CryptoJS (16.6 KB gzipped) loads on the homepage only for that. **And it never runs:** the page's SRI hash doesn't match the file cdnjs serves (`sha512-E8QSvWZ0…` vs `sha512-GO/J9HkW…` in the page), so browsers download it and then block it. The tracker silently stores plain JSON instead. `beforeunload` is unreliable on mobile and blocks the back/forward cache in some browsers. `SESSION_TIMEOUT` is unused. | `js/analytics.js:199-215`, `:226`, `index.html:126` | Slower homepage for a fallback that misleads anyway (P5). |
| P15 | **Blog list waits for JavaScript.** `renderProjects` runs on `DOMContentLoaded`, which waits for the parser-blocking CDN script. | `script.js:52`, `index.html:126-128` | Cards pop in late, shift the layout, and are invisible to no-JS crawlers and link previews. |
| P16 | **Missing basics.** No favicon (404 today), no meta description or Open Graph tags, no skip link, no focus styles beyond the browser default, no `prefers-reduced-motion`, and a heading skip on the dashboard (h1 to h3). Canvases have no text alternative. | both pages | Accessibility and link-sharing polish. |
| P17 | **Repo hygiene.** `node_modules/` (820 files) is committed. `express` and `cors` are listed but unused, since the server is `node:http`. Pages publicly serves `server/`, `deploy/`, `scripts/` and `package.json` (nothing secret in them; Jekyll does skip `node_modules`). | `.gitignore`, `package.json` | Noise in diffs and reviews. |

---

## 2. Visual design and layout

### Direction: commit to neo-brutalism

Keep the parts that already have character (huge uppercase name, black rules, Helvetica, the blue
and pink accents). Replace the soft-UI half so every surface follows one rule set:

| Remove | Replace with |
|--------|--------------|
| Blurred shadows (`0 8px 20px rgba…`) | Hard offset shadow: `6px 6px 0 var(--ink)` |
| 18–32 px radii, pill shapes | `--radius: 4px` (or 0); square buttons and tags |
| Radial gradients, blur glow, `backdrop-filter` | Flat fills; one highlight colour used sparingly |
| Gradient brand-icon tiles | Flat square icon tile, ink border, one accent fill |
| Hover `scale()` / lift on non-interactive things | Motion only on links and buttons: press-in effect (`translate(3px,3px)`, shadow shrinks) |
| 1 px translucent borders | `3px solid var(--ink)` on cards, `2px` on small controls |

**Proposed tokens** (one `:root` block shared by both pages; every text pairing checked for AA):

```css
:root {
  --ink: #111;           /* 18.9:1 on white */
  --paper: #fff;         /* or #fffcf2 off-white: see open questions */
  --muted: #555;         /* 7.5:1: replaces #666/#999/rgba greys for small text */
  --blue: #116dff;       /* fills, borders, large text only (4.5:1, too close for small text) */
  --blue-ink: #0b57d0;   /* small blue text and links: 6.4:1 */
  --pink: #ed1566;       /* fills and chart marks only */
  --pink-ink: #c8104f;   /* pink text: 5.8:1; white on it is 5.8:1 */
  --highlight: #ffd60a;  /* "marker" fill behind ink text: 13.4:1 */
  --border: 3px solid var(--ink);
  --shadow: 6px 6px 0 var(--ink);
  --shadow-press: 2px 2px 0 var(--ink);
  --radius: 4px;
  --font-sans: "Helvetica Neue", Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace; /* labels, numbers, axes */
  --space-1: .5rem; --space-2: 1rem; --space-3: 1.5rem; --space-4: 2rem; --space-6: 4rem;
}
```

Use system fonts only, so there's no webfont cost. Set mono uppercase for labels, dates and all
dashboard numbers, with `font-variant-numeric: tabular-nums`, which gives the "data terminal" feel
neo-brutal dashboards usually have.

### Page by page

- **Nav:**
  - "SK" monogram or name on the left, links on the right, with a 3 px ink bottom border instead of
    the translucent blur.
  - Order and labels match the page: About · Writing · Contact · **Insights** (square button with a
    hard shadow).
  - Highlight the current section as you scroll: an IntersectionObserver adds `aria-current` and a
    highlight underline.
  - On phones the links wrap onto a second row, or become a horizontally scrollable strip with
    `overflow-x: auto`. Either fixes P3; the scrollable strip keeps the nav one line tall.
- **Hero:**
  - Keep the huge name.
  - Bio card becomes a static bordered card with a hard shadow, with no hover motion.
  - Focus pills become square tags with no hover, since they aren't links.
  - Fix the typo and the title mismatch.
  - CTA hierarchy: primary "Read my writing" or "Get in touch", secondary "Insights". Today the
    hero's only button sends visitors to analytics about themselves (see open questions).
  - Optionally add a short "now" line (current role or focus) on a `--highlight` marker fill.
- **Writing (blogs):**
  - Render the cards as static HTML in `index.html`, or keep the JS array but render it inline
    without waiting on any CDN script (fixes P15).
  - Columns: 3 on desktop, 2 on tablet, 1 on phone, with one explicit `grid-template-columns` per
    breakpoint and the dead rule deleted.
  - Each card is a bordered tile showing the thumbnail as a real `<img loading="lazy" width height>`
    on a 16:9 frame, a mono date, the title, and a "Medium ↗" marker.
  - Hover/focus: press-in shadow. Shuffling the image in and out on hover goes away.
  - The three posts sharing the placeholder need real images, or the list goes text-only.
  - Add a final "All posts on Medium →" tile.
- **Contact:**
  - Flat tiles: icon on an accent square with an ink border, and a bold ink label at 4.5:1 or better.
  - 2 columns on phones instead of 6 stacked 110 px cards (about 800 px of scrolling today).
  - "X (Twitter)" label; `https://` for Gravatar.
  - Decide whether Gravatar earns a tile.
- **Footer:**
  - Keep the quote.
  - Add the year, and a short "How visits are counted" link to a privacy note or the Insights page.
- **Head:** SVG favicon, meta description, Open Graph and Twitter card tags with a simple brutal
  card image (name and title on the `--highlight` colour), so LinkedIn and X previews look
  intentional.

### Dashboard layout

```
┌────────────────────────────────────────────────────────────────┐
│ SK            About  Writing  Contact               [INSIGHTS] │
├────────────────────────────────────────────────────────────────┤
│ INSIGHTS                                                       │
│ Open stats for this site · times in IST · updated 2 min ago ●  │
│ [24H] [7D] [30D] [90D] [ALL]        Device [All ▾] Source [All ▾]│
│ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐            │
│ │VISITS    │ │MEDIAN    │ │ENGAGED   │ │CONTACT   │            │
│ │ 312      │ │TIME  48s │ │VISITS 41%│ │CLICKS  9 │            │
│ │▲ 12% vs  │ │▼ 3s      │ │▲ 4 pts   │ │▲ 2       │            │
│ │prev 30d  │ │          │ │          │ │          │            │
│ └──────────┘ └──────────┘ └──────────┘ └──────────┘            │
│ ┌ VISITS PER DAY ───────────────────────────────────────────┐  │
│ │ ▁▃▂▅▇▃▂▁▁▄▆▃ …  (zero-filled bars; hover/focus = value)    │  │
│ └───────────────────────────────────────────────────────────┘  │
│ ┌ WHERE VISITORS COME FROM ─┐ ┌ MOST-CLICKED POSTS ─────────┐  │
│ │ linkedin.com  ███████ 41  │ │ Kubernetes Arch… ██████ 18  │  │
│ │ direct        ████ 22     │ │ Docker to K8s    ████ 11    │  │
│ └───────────────────────────┘ └─────────────────────────────┘  │
│ ┌ HOW FAR PEOPLE GET ───────┐ ┌ CONTACT CLICKS ─────────────┐  │
│ │ About    ██████████ 100%  │ │ LinkedIn ████ 5             │  │
│ │ Writing  ██████ 62%       │ │ GitHub   ██ 3               │  │
│ │ Contact  ███ 31%          │ │ Email    █ 1                │  │
│ └───────────────────────────┘ └─────────────────────────────┘  │
│ ┌ DEVICES ──────────────────┐ ┌ BROWSERS ───────────────────┐  │
│ │ Desktop  ███████ 225      │ │ Chrome   ███████ 198        │  │
│ │ Mobile   █████ 151        │ │ Safari   ████ 103           │  │
│ └───────────────────────────┘ └─────────────────────────────┘  │
│ ┌ WHEN PEOPLE VISIT (IST) ─────────────────────────────────┐   │
│ │ Mon ░▒▓░░…  7×24 grid                                    │   │
│ └──────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────┘
```

Cards share the homepage's tokens (ink border, hard shadow, mono labels). KPI cards are 4 across on
desktop, 2×2 on tablet, and a 2-column grid on phones (not 6 full-width stacked cards).

---

## 3. Responsiveness and accessibility

### Responsiveness

- Breakpoints: about 480 px (phone), 768 px (tablet) and 1100 px (desktop). Test at 320, 360, 390,
  768, 1024 and 1440 px.
- `body` padding `clamp(1rem, 4vw, 2rem)` instead of a fixed 2 rem.
- No fixed minimum wider than 300 px in any grid (`minmax(min(100%, 280px), 1fr)`), which fixes P4.
- Nav fix as above (P3). Add `scroll-margin-top` on sections equal to the nav height, so anchor
  jumps stay clear of the bar if it grows to two rows.
- Charts on phones:
  - Horizontal bars, so labels never rotate.
  - The heatmap collapses to day-of-week and hour-of-day strips.
  - Legends are removed wherever there's a single series (today each chart shows a redundant
    legend).
- Touch targets of at least 44×44 px for nav links, range buttons and filter controls.

### Accessibility, to WCAG 2.2 AA

- Contrast: replace `#999`, `rgba(0,0,0,.45)` and `#ED1566` text with `--muted` and `--pink-ink`.
  The status/error line becomes a bordered banner, no longer subtle grey text.
- A skip link ("Skip to content") as the first focusable element.
- `:focus-visible`: 3 px `--blue-ink` outline with a 3 px offset, on every link, button and card.
  Today you can only follow focus by the browser default.
- `@media (prefers-reduced-motion: reduce)`: no transforms or transitions.
- Semantics:
  - The dashboard goes h1, then h2 per card.
  - KPIs as a `<dl>` (term = label, definition = value plus delta text, e.g. "up 12% on the previous
    30 days", not an arrow alone).
  - Range picker as a `role="radiogroup"` or real radio inputs.
- Charts:
  - Every chart gets `role="img"` and an `aria-label` that states the takeaway ("Visits per day,
    last 30 days: 312 total, peak 28 on 9 Dec").
  - Each chart's numbers also sit in a `<table>` that only screen readers see. (The visible
    "show as tables" toggle was dropped in review.)
  - No meaning carried by colour alone: the doughnut goes away and every bar is labelled.
- `aria-live="polite"` status region for loading, updated and error messages, and `aria-busy` on
  cards while loading.
- External links: a visible ↗ plus visually hidden "(opens in new tab)" when `target="_blank"`. Pick
  one policy for blog and contact links, which currently differ.
- Keep decorative SVGs `aria-hidden`.

---

## 4. Dashboard improvements

### 4.1 Metrics: what to show, what to drop

Rename "sessions" to **visits**: a session is created per page load, and there's no visitor ID by
design.

| Keep or add | Definition | Why |
|-------------|------------|-----|
| **Visits** + delta vs the previous period | rows with `first_seen` in range | Growth at a glance |
| **Median visible time** | median `time_on_screen` | The mean is skewed by one long visit, and the median is more honest at small numbers |
| **Engaged visits %** | visible ≥ 10 s **or** scroll ≥ 50 % **or** any outbound click | The opposite of a bounce rate, and easy to explain |
| **Read to the end %** | scroll depth ≥ 90 % | Replaces the average scroll depth, which hides the distribution |
| **Contact clicks** (+ rate per visit) | outbound clicks on contact tiles | The portfolio's real "conversion" |
| **Most-clicked posts** | outbound clicks on blog cards, by post ID | What content pulls people in |
| **Where visitors come from** | referrer host (+ `utm_source`), "Direct" when empty | The most useful number for a portfolio shared on LinkedIn and X. **Needs a tracker change.** |
| **How far people get** (section reach) | % of visits where each section was ≥ 50 % visible at least once | Replaces summed section seconds (broken by P2 and hard to read) |
| **Devices** | mobile < 768 px ≤ tablet < 1100 px ≤ desktop, from window width | Replaces the raw-resolution chart |
| **Browsers / OS** | parsed from user agent on the server, top 5 + Other | What "Device & Browser Stats" promised |
| **When people visit** | 7×24 heatmap in IST | Replaces "Peak engagement", which is one noisy hour. Hidden below about 50 visits in range, with a note. |

**Drop:** total clicks (the noisy raw count includes clicks on paragraphs), the click-label doughnut,
the screen-resolution chart, and summed section seconds.

### 4.2 Charts

The forms are deliberately simple: time series as bars, rankings as labelled horizontal bars, and a
heatmap grid.

- **Visits per day:**
  - Zero-filled column bars, daily for 7 days and longer, hourly for 24 hours.
  - A previous-period ghost series in light ink is optional.
  - Bars, not a line, because the data is low-count and gappy, and a line would imply continuity.
- **Rankings** (sources, posts, contacts, browsers, sections): sorted horizontal bars with the value
  printed at the end and long labels truncated with a tooltip. At most 8 rows plus an "Other" row.
- **Devices:** one 100 % stacked bar, or three labelled bars.
- **Heatmap:** a CSS grid of 168 cells, a single-hue ramp from paper to `--blue`, labelled axes, and
  a cell value on hover or focus.
- **Rendering library: recommend dropping Chart.js** for small hand-written SVG/CSS components:
  - Bars, rankings and the heatmap are plain `<div>` widths or a CSS grid; only the time series
    needs SVG.
  - It removes 75 KB gzipped and the unpinned CDN dependency (P7).
  - The marks can follow the brutal style (ink outlines, square ends, mono axes).
  - Real DOM text is accessible by default.
  - Alternative if you'd rather not: keep Chart.js but pin it (`chart.js@4.6.3/dist/chart.umd.min.js`
    with SRI, or self-host it under `vendor/`) and give it a theme. Either way, pin it in Phase 0.

### 4.3 Time ranges and filters

- **Ranges:** 24 h · 7 d · **30 d (default)** · 90 d · All.
  - Each KPI compares against the previous period of equal length.
  - The range is kept in the URL (`insights.html?range=7d`), so views can be linked
    and survive a reload.
- **Time zone:**
  - Bucket on the server in a fixed zone, default `Asia/Kolkata`.
  - IST has no DST, so a fixed +330 min offset is exact; this fixes P9.
  - Label it on the time-based cards ("Visits by day and hour, IST").
- **No filters** (decided in review): the range is the only control. Device and source are shown
  as their own ranked bar charts instead of dropdowns.
  - **Bots:** always excluded.
  - **Your own visits:** always excluded (see the opt-out in §4.6).

### 4.4 Empty, low-data, loading and error states

| State | Today | Proposed |
|-------|-------|----------|
| Loading | Literal `0`, `0s`, `0%` | Skeleton blocks (hatched ink pattern, brutal-friendly), `aria-busy`, status "Loading stats…" |
| Slow or hung API | Waits forever | `AbortController` timeout of about 8 s, then the error state |
| API down (home server off, Funnel error, 5xx) | Shows this browser's own visits as if they were the totals | Banner: "Live stats are offline: the server that collects them isn't answering. Showing the last snapshot from 17 Dec, 14:05 IST." Uses the **last good API response cached in the dashboard's own localStorage**. Retry button. With no cached snapshot: "Stats are offline right now. Try again later." Never mix in local visits. |
| 429 / 4xx | Same as down | Short specific message; retry after `Retry-After` |
| No visits in range | Whole dashboard replaced with "Interact with the main site first!" | Per page: "No visits in the last 24 hours" + a button to widen the range. Cards keep their frames. |
| Too few visits | Shows a confident "peak hour" off 1–2 visits | When the range has fewer than 30 visits, a header note: "Based on N visits: treat trends as rough". The heatmap is hidden below 50. |
| Field not collected yet (e.g. referrer, added later) | n/a | Per card: "Collecting since 3 Jan 2027", driven by `fieldsSince` in the API response, so older visits don't count as "Direct". |
| Stale data | Not shown | "Updated N min ago" from `generatedAt`. Refreshes every 60 s while the tab is visible; the server caches for 30 s anyway. |

### 4.5 How the dashboard pulls from the API

Keep `GET /metrics` exactly as it is until both the dashboard and `scripts/weeklyReport.js` have
moved. Add one new read endpoint:

```
GET /v2/summary?range=30d&tz=Asia/Kolkata
```

```jsonc
{
  "range": { "key": "30d", "from": "2026-11-17T18:30:00Z", "to": "2026-12-17T10:40:00Z", "tz": "Asia/Kolkata" },
  "generatedAt": "…", "since": "…", "fieldsSince": { "referrer": "2027-01-03", "outbound": "2027-01-03" },
  "sample": 312,
  "kpis": {
    "visits":          { "value": 312, "previous": 279 },
    "medianVisibleSec":{ "value": 48,  "previous": 51 },
    "engagedRate":     { "value": 0.41,"previous": 0.37 },
    "readToEndRate":   { "value": 0.22,"previous": 0.20 },
    "contactClicks":   { "value": 9,   "previous": 7 }
  },
  "series": { "granularity": "day", "points": [{ "t": "2026-11-18", "visits": 7 }] },   // zero-filled
  "top": {
    "sources":  [{ "key": "linkedin.com", "visits": 41 }],
    "posts":    [{ "key": "post:k8s-architecture", "label": "Kubernetes Architecture…", "clicks": 18 }],
    "contacts": [{ "key": "contact:linkedin", "clicks": 5 }],
    "browsers": [{ "key": "Chrome", "visits": 168 }],
    "os":       [{ "key": "macOS", "visits": 120 }]
  },                                                   // each list top 8 + "other": bounded payload
  "devices":  { "mobile": 98, "tablet": 17, "desktop": 197 },
  "sections": { "about": 1.0, "writing": 0.62, "contact": 0.31 },   // reach
  "heatmap":  [[0,1,0, …24], …7]                        // IST day-of-week × hour, or null below 50 visits
}
```

Server work behind it:

- **Query by range:** `WHERE first_seen >= ? AND first_seen < ?`. The `sessions_first_seen` index
  already exists. Today every request reads and `JSON.parse`s every row ever stored.
- **Extracted columns,** added by `ALTER TABLE … ADD COLUMN` and backfilled from `data` once at
  startup: `device_class`, `browser`, `os`, `is_bot`, `referrer_host`, `utm_source`, `engaged`,
  `outbound_count`. Filters and KPIs then run as SQL; only the top-posts and top-contacts lists need
  the JSON.
- **Caching:**
  - Keyed by the normalised query string with a 30–60 s TTL; the current cache is a single slot.
  - Send `Cache-Control: public, max-age=30` on `/v2/summary` so the browser can reuse it. `/metrics`
    currently sends `no-store`.
- **Bots:** flag by user agent (`bot|crawl|spider|headless|lighthouse|preview` …) instead of
  deleting, so the decision can be revisited later.
- **Validation:** whitelist `range`, `tz`, `device` and `source`. `source` must match a host-name
  pattern, and any unknown value returns 400.
- **Tests** with the built-in `node:test` (no new dependencies): seed an in-memory DB and check
  zero-filling, IST bucketing, range edges, previous-period maths, top-N with "other", and the
  low-sample `heatmap: null`.

### 4.6 Tracker changes the dashboard depends on

- Fix **P2**: pause section timing on `visibilitychange` → hidden, and resume on visible.
- **Outbound clicks by ID:**
  - Add `data-track="post:<slug>"` and `data-track="contact:<name>"` to links.
  - Record `{ type: "outbound", id, ts }` on click of a link carrying `data-track` (use `closest()`,
    so clicking the card's inner `<span>` counts for the card).
  - This replaces `tagName + innerText` labels, which are noisy, split per element, and can capture
    arbitrary page text.
- **Source:** on the first sync only, send the `document.referrer` **host** (not the full URL) and
  `utm_source`/`utm_medium`/`utm_campaign` from the query string.
- **Drop** click x/y (viewport coordinates can't make a real heatmap, and nothing uses them) and the
  60-character click text.
- **Drop** the localStorage history, the AES layer and the CryptoJS script; the dashboard caches its
  own last snapshot instead (P14).
- Use `pagehide` and `visibilitychange` for the final beacon instead of `beforeunload`.
- **Owner opt-out:** visiting `insights.html?optout=1` (or a button on the dashboard) sets
  `localStorage.analytics_optout = "1"` on that device, and the tracker skips it. This keeps your
  own test visits out of the numbers.
- **Server side:**
  - The sanitizer in `analyticsStore.js` gets bounded rules for the new fields: `id` matches
    `^(post|contact):[a-z0-9-]{1,48}$`, and the referrer host matches a host-name pattern of at most
    253 characters.
  - Unknown fields are already stripped, so deploying the site before the API loses the new fields
    but breaks nothing.

---

## 5. Performance

| Item | Today | Change | Gain |
|------|-------|--------|------|
| CryptoJS on homepage | 16.6 KB gz, parser-blocking, delays `DOMContentLoaded` and the blog grid | Remove (with the localStorage history) | Faster first render; no third-party script on the homepage at all |
| Chart.js on dashboard | 75 KB gz, unpinned, in `<head>` and render-blocking | Replace with SVG/CSS components, or pin + SRI + `defer` | −75 KB, or at least a stable, non-blocking load |
| Blog grid | Rendered by JS after the CDN script | Static HTML (or an inline render that doesn't wait) | No layout shift; crawlers and link previews see the posts |
| Thumbnails | CSS `background-image` on a hidden `::before`: downloaded but unseen (about 75 KB total) | `<img loading="lazy" decoding="async" width height>` | Only loaded near the viewport; no layout shift |
| Tracker per click | Decrypt, encrypt and rewrite up to 100 sessions in localStorage | Just mutate the in-memory snapshot; send on the existing schedule | No main-thread spikes on clicks |
| Tracker load | Sync script before `script.js` | `defer`, and start after `load` (already does) | Never blocks parsing |
| `/metrics` | Full table scan + JSON parse per 30 s window | Range queries, extracted columns, per-key cache, `Cache-Control: max-age=30` | Stays fast on the old laptop as rows grow |
| Unload | `beforeunload` (can disable the back/forward cache) | `pagehide` | Instant back/forward navigation |
| Favicon | 404 on every visit | Inline SVG favicon | One fewer failed request |

Budget to hold after the work: homepage ≤ 30 KB of first-party HTML+CSS+JS with no third-party
scripts; dashboard ≤ 40 KB gzipped of JS.

---

## 6. Phased task list

Each phase can ship on its own. Site changes go live on push to `master` (GitHub Pages builds from
`master` at `/`). API changes go out with `./deploy/deploy.sh`. **Deploy the API before the site**
whenever the payload or the endpoints change.

### Phase 0: fix what's broken (about 1 day)

| # | Task | Files | Effort |
|---|------|-------|--------|
| 0.1 | Fix the timeline: sort a copy, parse keys as `${key}:00:00Z`, zero-fill missing hours (P1) | `insights.html` | S |
| 0.2 | Pause section timing while hidden (P2); note the fix date for the open question on old data | `js/analytics.js` | S |
| 0.3 | Nav wraps or scrolls on phones (P3) | `styles.css` | S |
| 0.4 | Dashboard grid `minmax(min(100%, 280px), 1fr)` (P4) | `insights.html` | S |
| 0.5 | Fetch timeout, honest error banner, stop showing local-browser data as totals (P5, P6) | `insights.html` | M |
| 0.6 | Loading placeholders instead of fake zeros (P6) | `insights.html` | S |
| 0.7 | Pin Chart.js + SRI (P7); temporary if Phase 3 drops it | `insights.html` | S |
| 0.8 | Content fixes: typo, title, nav labels and order, https Gravatar, "X (Twitter)" (P11) | `index.html` | S |
| 0.9 | Contrast fixes for the two greys and pink text (P10) | `styles.css`, `insights.html` | S |

### Phase 1: design system and homepage refresh (2–3 days)

| # | Task | Files | Effort |
|---|------|-------|--------|
| 1.1 | Tokens + reset; delete dead rules; move dashboard styles into the shared CSS (or `insights.css`) (P13) | `styles.css`, `insights.html` | M |
| 1.2 | Nav redesign: monogram, active section, mobile layout, `scroll-margin-top` | `index.html`, `styles.css`, small JS | M |
| 1.3 | Hero/bio restyle; static tags; CTA hierarchy (P12) | `index.html`, `styles.css` | M |
| 1.4 | Writing grid: static markup, real `<img>`, 3/2/1 columns, ↗ markers, "All posts" tile (P12, P15) | `index.html`, `script.js`, `styles.css` | M |
| 1.5 | Contact tiles: flat brutal style, 2 columns on phones | `index.html`, `styles.css` | S |
| 1.6 | Footer, SVG favicon, meta description, Open Graph card image (P16) | `index.html`, new `images/` assets | S |
| 1.7 | Accessibility pass: skip link, `:focus-visible`, reduced motion, link policy (P16) | both pages | M |
| 1.8 | Drop CryptoJS and the localStorage history; `defer` scripts; `pagehide` (P14) | `js/analytics.js`, both pages | S |
| 1.9 | Repo hygiene: untrack `node_modules/`, drop unused `express`/`cors`, add `_config.yml` `exclude` for `server/ deploy/ scripts/ docs/` if you'd rather Pages didn't serve them (P17) | `.gitignore`, `package.json` | S |

### Phase 2: analytics data quality and API v2 (2–3 days)

| # | Task | Files | Effort |
|---|------|-------|--------|
| 2.0 | **Copy `analytics.db` off the server before any schema change** (no backup exists today) | — | S |
| 2.1 | Tracker: `data-track` IDs, outbound events, referrer host + UTM, drop x/y and click text | `js/analytics.js`, `index.html` | M |
| 2.2 | Sanitizer rules for the new fields | `shared/analyticsStore.js` | S |
| 2.3 | Migration: extracted columns + backfill; bot flag; UA → browser/OS (a small regex table, no dependency) | `shared/analyticsStore.js` | M |
| 2.4 | `GET /v2/summary`: ranges, IST buckets, previous period, zero-fill, top-N, `fieldsSince`, per-key cache | `server/analytics-server.js`, `shared/analyticsStore.js` | L |
| 2.5 | Owner opt-out flag | `js/analytics.js`, `insights.html` | S |
| 2.6 | `node:test` suite for the summary maths and the sanitizer | new `test/` | M |
| 2.7 | Deploy the API, check `/v2/summary` with curl, then push the tracker | — | S |

### Phase 3: dashboard rebuild (3–4 days)

| # | Task | Files | Effort |
|---|------|-------|--------|
| 3.1 | Layout: header (status, last updated), range picker, KPI `<dl>` row with deltas | `insights.html`, CSS | M |
| 3.2 | Chart components: time-series bars (SVG), ranking bars, devices bar, heatmap grid (or a Chart.js theme) | new `js/charts.js` | L |
| 3.3 | Wire up to `/v2/summary`: fetch with timeout, cache the last good snapshot, URL state, 60 s refresh while visible | new `js/insights.js` | M |
| 3.4 | All states: skeleton, per-card empty, low sample, field-not-collected, offline banner, retry | `js/insights.js`, CSS | M |
| 3.5 | Accessibility: `aria-label` summaries, screen-reader tables, live region | `js/insights.js` | M |
| 3.6 | Move `weeklyReport.js` to `/v2` logic with a real 7-day window (today it emails all-time totals under "Weekly") | `scripts/weeklyReport.js` | S |
| 3.7 | Retire `/metrics` once nothing calls it | server | S |

### Phase 4: optional

| # | Task | Effort |
|---|------|--------|
| 4.1 | Dark mode (`prefers-color-scheme`): ink and paper swap, shadows become `--highlight` or white | M |
| 4.2 | ~~Click a ranking row to filter the whole dashboard by it~~ (dropped: no filters) | — |
| 4.3 | Daily unique visitors via a cookieless salted hash (IP + UA + a salt rotated daily, never stored raw), if the privacy trade-off is acceptable | M |
| 4.4 | Short privacy note page: what's collected and kept, how to opt out | S |
| 4.5 | Data retention policy (e.g. drop raw rows after 13 months, keep daily rollups) | M |

Rough total: Phases 0–3 come to about 8–11 working days. Phase 0 alone removes every bug listed
above.

### Verification per phase

- Re-run the headless screenshot and measure pass used for this plan at 320, 360, 390, 768 and
  1440 px. Check no nav item has a negative `left` and `scrollWidth` equals the viewport.
- Check every token pairing for contrast (the AA numbers above were computed).
- Walk the keyboard through both pages: skip link, visible focus, logical order.
- Run the `node:test` suite. Check API changes on a seeded local DB before `deploy.sh`.
- After deploy: `curl /health`, `curl /v2/summary?range=7d`, then load the live dashboard with the
  API stopped to see the offline banner.

---

## 7. Open questions for you

1. **Who is the dashboard for?** It's linked as the hero's only CTA, so today it reads as a public
   "open stats" page.
   - If public: keep the CTA small and secondary, show rates and rankings, and avoid anything
     sensitive (e.g. full referrer URLs).
   - If it's really for you: it could move off the public site, e.g. served only on your tailnet,
     with Funnel exposing just `/collect`. That changes Phases 2–3.
2. **How far into neo-brutalism?** Full commitment (hard shadows, 3 px borders, off-white `#fffcf2`
   paper, yellow highlight), or "brutal-lite" (borders and hard shadows on white, no new colours)?
   Keep blue + pink as the accents?
3. **Blog thumbnails:** source real images for the three posts that share a placeholder, or go to a
   text-only list, which suits the style and is lighter?
4. **Time zone:** fixed IST for everyone, or the viewer's local time?
5. **New data collection:** OK to add referrer host + UTM, device class and browser/OS? Should the
   tracker honour Global Privacy Control / Do Not Track? Do you want the cookieless unique-visitor
   count (4.3)?
6. **Charts:** happy to drop Chart.js for small hand-written SVG/CSS charts (recommended), or keep
   Chart.js pinned?
7. **No build step:** the plan keeps plain HTML/CSS/JS (ES modules at most). Is that still what you
   want?
8. **Existing section-time data** is polluted by P2. Reset the section stats, ignore visits before
   the fix date in section metrics, or leave it?
9. **Your own visits:** is a one-time opt-out link on each of your devices enough?
10. **Content:** ~~"Lead AI Engineer" or "Lead Data Scientist"?~~ Decided: "AI Engineer" everywhere, and the dashboard is called "Live stats". Keep Gravatar and Twitter/X? Keep the
    plain `mailto:` link (spam exposure) or use a contact form/obfuscation?
11. **Weekly report:** is `scripts/weeklyReport.js` running anywhere? Should it run on the home
    server as a CronJob, or be retired in favour of the dashboard?
12. **Retention and backups:** visits are kept forever and the DB has no backup. Do you want a
    retention limit and a scheduled backup of `analytics.db` before this grows?
13. **Dark mode:** wanted, or out of scope?
