// GET /v2/summary: the numbers behind the Live stats page (insights.html).
//
// Pure functions over visit rows, so they can be tested without a database
// (test/summaryV2.test.js). The response shape is the one js/insights.js reads.
//
// All calendar maths is in IST. India has no daylight saving, so UTC+5:30 is exact all year.

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const IST = 330 * 60e3;
const TZ = 'Asia/Kolkata';
const RANGES = ['24h', '7d', '30d', '90d', 'all'];
const HEATMAP_MIN = 50;      // below this many visits a day-by-hour grid is mostly noise
const TOP_SOURCES = 6;
const TOP_BROWSERS = 6;

// Titles of the homepage's post links (data-track="post:…"). A key missing here still
// counts; the dashboard then shows the key itself.
const POSTS = {
    'post:kubernetes-architecture': 'Kubernetes Architecture: High Level Components',
    'post:docker-to-kubernetes': 'Docker to Kubernetes: A Visual Guide',
    'post:fastapi-docker-debugging': 'Simplified Debugging for FastAPI in Docker',
    'post:llm-chatbot-part-1': 'LLM Chatbot Series — Part 1: What Is an AI Agent?',
    'post:fastapi-in-action': 'FastAPI in Action: Seamlessly Deploy ML Models',
    'post:llm-chatbot-part-2': 'LLM Chatbot Series — Part 2: Baseline for Prompts',
};
const CONTACTS = {
    'contact:email': 'Email',
    'contact:github': 'GitHub',
    'contact:linkedin': 'LinkedIn',
    'contact:x': 'X (Twitter)',
    'contact:stackoverflow': 'Stack Overflow',
    'contact:gravatar': 'Gravatar',
};

// Visits recorded before clicks carried data-track keys only have the clicked element's
// text (upper-cased by the old page's CSS), so match that.
const LEGACY_CONTACT_TEXT = {
    email: 'contact:email',
    github: 'contact:github',
    linkedin: 'contact:linkedin',
    twitter: 'contact:x',
    'x (twitter)': 'contact:x',
    'stack overflow': 'contact:stackoverflow',
    gravatar: 'contact:gravatar',
};

const TRACK_KEY = /^(post|contact):[a-z0-9-]{1,60}$/;
const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|python|curl|wget|httpclient|java\//i;

// Referrers that are the same place under another name.
const SOURCE_ALIASES = {
    'lnkd.in': 'linkedin.com',
    'com.linkedin.android': 'linkedin.com',
    't.co': 'x.com',
    'twitter.com': 'x.com',
    'l.facebook.com': 'facebook.com',
    'lm.facebook.com': 'facebook.com',
    'out.reddit.com': 'reddit.com',
    'old.reddit.com': 'reddit.com',
    'com.google.android.gm': 'gmail',
    'mail.google.com': 'gmail',
    'com.google.android.googlequicksearchbox': 'google.com',
};

// ---------- IST calendar ----------

const pad = (n) => String(n).padStart(2, '0');
const istParts = (t) => {
    const d = new Date(t + IST);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), dow: (d.getUTCDay() + 6) % 7 };
};
const startOfHour = (t) => Math.floor((t + IST) / HOUR) * HOUR - IST;
const startOfDay = (t) => Math.floor((t + IST) / DAY) * DAY - IST;
const startOfWeek = (t) => startOfDay(t) - istParts(t).dow * DAY;           // Monday
const startOfMonth = (t) => { const p = istParts(t); return Date.UTC(p.y, p.m, 1) - IST; };
const addMonths = (t, n) => { const p = istParts(t); return Date.UTC(p.y, p.m + n, 1) - IST; };
const istDate = (t) => { const p = istParts(t); return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`; };

const BUCKET = {
    hour: { start: startOfHour, step: (t) => t + HOUR },
    day: { start: startOfDay, step: (t) => t + DAY },
    week: { start: startOfWeek, step: (t) => t + 7 * DAY },
    month: { start: startOfMonth, step: (t) => addMonths(t, 1) },
};

function bucketKey(t, granularity) {
    const p = istParts(t);
    if (granularity === 'hour') return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T${pad(p.h)}`;
    if (granularity === 'month') return `${p.y}-${pad(p.m + 1)}`;
    return istDate(t);                                                       // a day, or a week's Monday
}

// The window a range covers, ending with the current (partial) hour, day, week or month.
// `first` is the first visit ever; "all" picks the step that keeps the chart readable.
function windowFor(range, now, first = null) {
    if (range === '24h') {
        const to = startOfHour(now) + HOUR;
        return { from: to - 24 * HOUR, to, granularity: 'hour' };
    }
    if (range === '7d' || range === '30d') {
        const to = startOfDay(now) + DAY;
        return { from: to - (range === '7d' ? 7 : 30) * DAY, to, granularity: 'day' };
    }
    if (range === '90d') {
        const to = startOfWeek(now) + 7 * DAY;
        return { from: to - 13 * 7 * DAY, to, granularity: 'week' };
    }
    const start = Math.min(first ?? now, now);
    const span = now - start;
    if (span <= 62 * DAY) return { from: startOfDay(start), to: startOfDay(now) + DAY, granularity: 'day', all: true };
    if (span <= 400 * DAY) return { from: startOfWeek(start), to: startOfWeek(now) + 7 * DAY, granularity: 'week', all: true };
    return { from: startOfMonth(start), to: addMonths(now, 1), granularity: 'month', all: true };
}

// Earliest first_seen a summary for `range` needs: the window plus the period before it.
function rowsFrom(range, now, first = null) {
    const win = windowFor(range, now, first);
    return win.all ? 0 : win.from - (win.to - win.from);
}

// ---------- One visit ----------

function browserOf(ua) {
    if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
    if (/Edg(A|iOS)?\//.test(ua)) return 'Edge';
    if (/OPR\/|Opera/.test(ua)) return 'Opera';
    if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
    if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
    if (/Safari\//.test(ua)) return 'Safari';
    return 'Other';
}

// '' means the visitor came with no referrer (typed, bookmarked, or an app that hides it).
function sourceOf(referrer) {
    if (!referrer) return 'direct';
    const host = String(referrer).toLowerCase().replace(/^(www|m)\./, '');
    if (SOURCE_ALIASES[host]) return SOURCE_ALIASES[host];
    if (/^google\.[a-z.]+$/.test(host)) return 'google.com';
    if (/^bing\.[a-z.]+$/.test(host)) return 'bing.com';
    if (host === 'medium.com' || host.endsWith('.medium.com')) return 'medium.com';
    return host;
}

function clickKey(click) {
    if (!click || typeof click !== 'object') return null;
    if (typeof click.track === 'string' && TRACK_KEY.test(click.track)) return click.track;
    const text = String(click.text || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!text) return null;
    if (LEGACY_CONTACT_TEXT[text]) return LEGACY_CONTACT_TEXT[text];
    if (text.length >= 12) {
        for (const [key, title] of Object.entries(POSTS)) {
            const lower = title.toLowerCase();
            if (lower.startsWith(text) || text.startsWith(lower.slice(0, 40))) return key;
        }
    }
    return null;
}

// A stored row → the facts the summary needs, or null for a bot.
function parseVisit(row) {
    let data;
    try {
        data = JSON.parse(row.data);
    } catch {
        data = {};
    }
    if (!data || typeof data !== 'object') data = {};
    const info = data.deviceInfo && typeof data.deviceInfo === 'object' ? data.deviceInfo : {};
    const ua = String(info.userAgent || '');
    if (!ua || BOT_UA.test(ua)) return null;

    const keys = new Set();
    for (const click of Array.isArray(data.clicks) ? data.clicks : []) {
        const key = clickKey(click);
        if (key) keys.add(key);
    }
    const sections = data.sections && typeof data.sections === 'object' ? data.sections : {};
    const reached = (id) => Boolean(sections[id] && (sections[id].enters > 0 || sections[id].time > 0));
    const width = Number(String(row.screen_size || '').split('x')[0]);

    return {
        t: row.first_seen,
        seconds: row.time_on_screen || 0,
        scroll: row.scroll_depth || 0,
        // Viewport width, as the site's own breakpoints see it.
        device: !(width > 0) ? null : width < 768 ? 'mobile' : width < 1100 ? 'tablet' : 'desktop',
        browser: info.brave === true ? 'Brave' : browserOf(ua),
        // undefined: recorded before the tracker sent referrers, so unknown rather than direct.
        source: 'referrer' in data ? sourceOf(data.referrer) : undefined,
        keys,
        reached: { about: reached('about'), writing: reached('projects') || reached('writing'), contact: reached('contact') },
    };
}

// ---------- Aggregates ----------

const increment = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function kpis(visits) {
    const n = visits.length;
    const engaged = visits.filter((v) => v.seconds >= 10 || v.scroll >= 50 || v.keys.size > 0).length;
    let contactClicks = 0;
    for (const v of visits) for (const key of v.keys) if (key.startsWith('contact:')) contactClicks += 1;
    return {
        visits: n,
        medianVisibleSec: n ? median(visits.map((v) => v.seconds)) : null,
        engagedRate: n ? engaged / n : null,
        contactClicks,
    };
}

// Largest first, ties alphabetical, so the order is stable between refreshes.
const ranked = (map) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));

function summarize(rows, { range = '30d', now = Date.now(), first = null, referrerSince = null } = {}) {
    if (!RANGES.includes(range)) throw new RangeError(`unknown range ${range}`);
    const win = windowFor(range, now, first);
    const bucket = BUCKET[win.granularity];
    const span = win.to - win.from;

    const visits = rows.map(parseVisit).filter(Boolean);
    const current = visits.filter((v) => v.t >= win.from && v.t < win.to);
    const before = win.all ? null : visits.filter((v) => v.t >= win.from - span && v.t < win.from);
    const k = kpis(current);
    const p = before && kpis(before);
    const pair = (key) => ({ value: k[key], previous: p ? p[key] : null });

    // Visits over time, zero-filled.
    const perBucket = new Map();
    for (const v of current) increment(perBucket, bucket.start(v.t));
    const points = [];
    for (let t = win.from; t < win.to; t = bucket.step(t)) {
        points.push({ t: bucketKey(t, win.granularity), visits: perBucket.get(t) || 0 });
    }

    // Sources: only visits recorded since the tracker started sending referrers.
    const sourceCounts = new Map();
    for (const v of current) if (v.source !== undefined) increment(sourceCounts, v.source);
    const sourceRows = ranked(sourceCounts).map(([key, n]) => ({ key, visits: n }));
    const sources = sourceRows.slice(0, TOP_SOURCES);
    const otherSources = sourceRows.slice(TOP_SOURCES).reduce((a, s) => a + s.visits, 0);
    if (otherSources) sources.push({ key: 'other', visits: otherSources });

    // Post and contact clicks: each counted once per visit.
    const postCounts = new Map();
    const contactCounts = new Map();
    for (const v of current) {
        for (const key of v.keys) increment(key.startsWith('post:') ? postCounts : contactCounts, key);
    }
    const posts = ranked(postCounts).map(([key, clicks]) => ({ key, label: POSTS[key] || key.slice(5), clicks }));
    const contacts = ranked(contactCounts).map(([key, clicks]) => ({ key, label: CONTACTS[key] || key.slice(8), clicks }));

    const browserCounts = new Map();
    for (const v of current) increment(browserCounts, v.browser);
    const browserRows = ranked(browserCounts).filter(([key]) => key !== 'Other');
    const browsers = browserRows.slice(0, TOP_BROWSERS).map(([key, n]) => ({ key, visits: n }));
    const otherBrowsers = (browserCounts.get('Other') || 0) + browserRows.slice(TOP_BROWSERS).reduce((a, [, n]) => a + n, 0);
    if (otherBrowsers) browsers.push({ key: 'Other', visits: otherBrowsers });

    const devices = { mobile: 0, tablet: 0, desktop: 0 };
    for (const v of current) if (v.device) devices[v.device] += 1;

    const share = (id) => (k.visits ? current.filter((v) => v.reached[id]).length / k.visits : 0);

    let heatmap = null;
    if (k.visits >= HEATMAP_MIN) {
        heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
        for (const v of current) {
            const { dow, h } = istParts(v.t);
            heatmap[dow][h] += 1;
        }
    }

    return {
        range: { key: range, from: new Date(win.from).toISOString(), to: new Date(Math.min(win.to, now)).toISOString(), tz: TZ },
        generatedAt: new Date(now).toISOString(),
        since: first === null ? null : new Date(first).toISOString(),
        fieldsSince: { referrer: referrerSince === null ? null : istDate(referrerSince) },
        sample: k.visits,
        kpis: {
            visits: pair('visits'),
            medianVisibleSec: pair('medianVisibleSec'),
            engagedRate: pair('engagedRate'),
            contactClicks: pair('contactClicks'),
        },
        series: { granularity: win.granularity, points },
        top: {
            sources,
            sourcesTotal: sourceRows.reduce((a, s) => a + s.visits, 0),
            posts,
            postClicks: posts.reduce((a, s) => a + s.clicks, 0),
            contacts,
            browsers,
        },
        devices,
        sections: { about: share('about'), writing: share('writing'), contact: share('contact') },
        heatmap,
    };
}

module.exports = { RANGES, TZ, windowFor, rowsFrom, summarize, parseVisit, sourceOf, clickKey, browserOf };
