// Sample data for previewing insights.html without the analytics API.
// Open insights.html?mock or insights.html?mock=<state>. Every number here is invented,
// and the page shows a "sample data" flag whenever this module is in use.
//
// The response has the shape proposed for GET /v2/summary in docs/ui-dashboard-plan.md.
// States: data (default) · loading · empty · low · offline · offline-nosnap

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const IST = 330 * 60e3;                        // IST is UTC+5:30, no DST
const SINCE = Date.UTC(2026, 5, 1) - IST;      // sample history starts 1 Jun 2026, IST midnight
const REFERRER_SINCE = '2026-12-03';           // pretend referrers were added to the tracker then

const DEVICE_SHARE = { mobile: 0.36, tablet: 0.06, desktop: 0.58 };
const SOURCE_SHARE = {
    direct: 0.33, 'linkedin.com': 0.27, 'google.com': 0.15, 'medium.com': 0.1,
    'x.com': 0.07, 'github.com': 0.05, 'news.ycombinator.com': 0.02, 'duckduckgo.com': 0.01,
};
const POSTS = [
    ['post:kubernetes-architecture', 'Kubernetes Architecture: High Level Components', 0.27],
    ['post:docker-to-kubernetes', 'Docker to Kubernetes: A Visual Guide', 0.2],
    ['post:fastapi-docker-debugging', 'Simplified Debugging for FastAPI in Docker', 0.17],
    ['post:llm-chatbot-part-1', 'LLM Chatbot Series — Part 1: What Is an AI Agent?', 0.15],
    ['post:fastapi-in-action', 'FastAPI in Action: Seamlessly Deploy ML Models', 0.12],
    ['post:llm-chatbot-part-2', 'LLM Chatbot Series — Part 2: Baseline for Prompts', 0.09],
];
const CONTACTS = [
    ['contact:linkedin', 'LinkedIn', 0.38], ['contact:github', 'GitHub', 0.25], ['contact:email', 'Email', 0.17],
    ['contact:x', 'X (Twitter)', 0.08], ['contact:stackoverflow', 'Stack Overflow', 0.08], ['contact:gravatar', 'Gravatar', 0.04],
];
const BROWSERS = { Chrome: 0.5, Safari: 0.26, Edge: 0.08, Firefox: 0.06, Brave: 0.05, 'Samsung Internet': 0.03, Other: 0.02 };

function rng(seed) {
    let s = (seed >>> 0) % 2147483647 || 1;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
function hash(text) {
    let h = 2166136261;
    for (const ch of text) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
}
function poisson(mean, rand) {
    const limit = Math.exp(-mean);
    let k = 0;
    let p = 1;
    do { k += 1; p *= rand(); } while (p > limit);
    return k - 1;
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- One synthetic hourly history, built once ----------

const HOUR_WEIGHT = [0.2, 0.1, 0.08, 0.05, 0.05, 0.1, 0.3, 0.6, 0.9, 1.2, 1.4, 1.5, 1.4, 1.2, 1.1, 1.1, 1.2, 1.3, 1.5, 1.7, 1.8, 1.5, 1, 0.5];
const WEIGHT_SUM = HOUR_WEIGHT.reduce((a, b) => a + b, 0);
const NOW = Date.now();
const HISTORY = (() => {
    const rand = rng(20261217);
    const spikeDay = Math.floor((NOW + IST) / DAY) - 9;       // a post shared on LinkedIn 9 days ago
    const hours = [];
    for (let t = SINCE; t < NOW; t += HOUR) {
        const ist = new Date(t + IST);
        const dow = (ist.getUTCDay() + 6) % 7;                  // Mon = 0
        const growth = 0.55 + Math.min(1, (t - SINCE) / (200 * DAY)) * 0.6;
        let perDay = (dow < 5 ? 11 : 6.5) * growth;
        const sinceSpike = Math.floor((t + IST) / DAY) - spikeDay;
        if (sinceSpike >= 0 && sinceSpike < 5) perDay += 48 * Math.exp(-sinceSpike * 0.9);
        hours.push({ t, dow, hour: ist.getUTCHours(), v: poisson((perDay * HOUR_WEIGHT[ist.getUTCHours()]) / WEIGHT_SUM, rand) });
    }
    return hours;
})();

// ---------- IST calendar helpers ----------

const istParts = (t) => {
    const d = new Date(t + IST);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), dow: (d.getUTCDay() + 6) % 7 };
};
const pad = (n) => String(n).padStart(2, '0');
const startOfDay = (t) => Math.floor((t + IST) / DAY) * DAY - IST;
const startOfWeek = (t) => startOfDay(t) - istParts(t).dow * DAY;
const startOfMonth = (t) => { const p = istParts(t); return Date.UTC(p.y, p.m, 1) - IST; };
const addMonths = (t, n) => { const p = istParts(t); return Date.UTC(p.y, p.m + n, 1) - IST; };

function keyFor(t, granularity) {
    const p = istParts(t);
    if (granularity === 'hour') return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T${pad(p.h)}`;
    if (granularity === 'month') return `${p.y}-${pad(p.m + 1)}`;
    return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`;                // day, or a week's Monday
}

function windowFor(range) {
    if (range === '24h') {
        const to = Math.floor((NOW + IST) / HOUR) * HOUR - IST + HOUR;     // end of the current IST hour
        return { from: to - 24 * HOUR, to, granularity: 'hour', step: (t) => t + HOUR };
    }
    if (range === '7d' || range === '30d') {
        const days = range === '7d' ? 7 : 30;
        const to = startOfDay(NOW) + DAY;
        return { from: to - days * DAY, to, granularity: 'day', step: (t) => t + DAY };
    }
    if (range === '90d') {
        const to = startOfWeek(NOW) + 7 * DAY;
        return { from: to - 13 * 7 * DAY, to, granularity: 'week', step: (t) => t + 7 * DAY };
    }
    return { from: startOfMonth(SINCE), to: addMonths(NOW, 1), granularity: 'month', step: (t) => addMonths(t, 1), all: true };
}

// ---------- Thinning (the 'low' state): keep each visit with probability `keep`, deterministically ----------

function thinned(hours, keep, salt) {
    if (keep >= 1) return hours;
    return hours.map((h) => {
        const rand = rng(hash(`${salt}:${h.t}`));
        let v = 0;
        for (let i = 0; i < h.v; i++) if (rand() < keep) v += 1;
        return { ...h, v };
    });
}

// Integer split of `total` by weights (largest remainder), so the parts add up.
function split(total, weights) {
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const raw = weights.map((w) => (total * w) / sum);
    const out = raw.map(Math.floor);
    let left = total - out.reduce((a, b) => a + b, 0);
    raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => {
        if (left > 0) { out[i] += 1; left -= 1; }
    });
    return out;
}

function jitter(weights, rand, amount = 0.25) {
    return weights.map((w) => w * (1 - amount + rand() * amount * 2));
}

function summarize(query, { empty = false, low = false } = {}) {
    const range = query.range || '30d';
    const win = windowFor(range);
    const rand = rng(hash(range));
    let hours = HISTORY;

    const inRange = (from, to) => hours.filter((h) => h.t >= from && h.t < to);
    let current = inRange(win.from, win.to);
    const natural = current.reduce((a, h) => a + h.v, 0);
    if (empty) current = current.map((h) => ({ ...h, v: 0 }));
    if (low && natural > 8) current = thinned(current, 8 / natural, 'low');
    const currentSet = new Map(current.map((h) => [h.t, h]));
    hours = hours.map((h) => currentSet.get(h.t) || h);

    // Zero-filled series.
    const points = [];
    for (let t = win.from; t < win.to; t = win.step(t)) {
        const next = win.step(t);
        points.push({ t: keyFor(t, win.granularity), visits: current.filter((h) => h.t >= t && h.t < next).reduce((a, h) => a + h.v, 0) });
    }
    const visits = points.reduce((a, p) => a + p.visits, 0);
    const span = win.to - win.from;
    const prevVisits = win.all ? null : inRange(win.from - span, win.from).reduce((a, h) => a + h.v, 0);

    const median = visits ? Math.round(44 + rand() * 10) : null;
    const engaged = visits ? 0.37 + rand() * 0.08 : null;
    const readToEnd = visits ? 0.19 + rand() * 0.06 : null;
    const contactClicks = Math.round(visits * (0.026 + rand() * 0.01));
    const previous = (value, spread) => (win.all || prevVisits === null ? null : value === null ? null : value + (rand() - 0.55) * spread);

    // Sources only exist for visits since the referrer field was added.
    const referrerFrom = Date.UTC(...REFERRER_SINCE.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n)))) - IST;
    const withSource = current.filter((h) => h.t >= referrerFrom).reduce((a, h) => a + h.v, 0);
    const sourceKeys = Object.keys(SOURCE_SHARE);
    const sourceCounts = split(withSource, jitter(sourceKeys.map((k) => SOURCE_SHARE[k]), rand, 0.2));
    const ranked = sourceKeys.map((key, i) => ({ key, visits: sourceCounts[i] })).filter((s) => s.visits > 0).sort((a, b) => b.visits - a.visits);
    const sources = ranked.slice(0, 6);
    const rest = ranked.slice(6).reduce((a, s) => a + s.visits, 0);
    if (rest > 0) sources.push({ key: 'other', visits: rest });

    const postClicks = Math.round(visits * (0.09 + rand() * 0.03));
    const postCounts = split(postClicks, jitter(POSTS.map((p) => p[2]), rand));
    const posts = POSTS.map(([key, label], i) => ({ key, label, clicks: postCounts[i] }))
        .filter((p) => p.clicks > 0).sort((a, b) => b.clicks - a.clicks);

    const contactCounts = split(contactClicks, jitter(CONTACTS.map((c) => c[2]), rand));
    const contacts = CONTACTS.map(([key, label], i) => ({ key, label, clicks: contactCounts[i] }))
        .filter((c) => c.clicks > 0).sort((a, b) => b.clicks - a.clicks);

    const deviceKeys = ['mobile', 'tablet', 'desktop'];
    const deviceCounts = split(visits, jitter(deviceKeys.map((k) => DEVICE_SHARE[k]), rand, 0.12));
    const devices = Object.fromEntries(deviceKeys.map((k, i) => [k, deviceCounts[i]]));

    const browserKeys = Object.keys(BROWSERS);
    const browserCounts = split(visits, jitter(browserKeys.map((k) => BROWSERS[k]), rand, 0.15));
    const browsers = browserKeys.map((key, i) => ({ key, visits: browserCounts[i] }))
        .filter((b) => b.visits > 0)
        .sort((a, b) => (a.key === 'Other') - (b.key === 'Other') || b.visits - a.visits);

    let heat = null;
    if (visits >= 50) {
        heat = Array.from({ length: 7 }, () => new Array(24).fill(0));
        for (const h of current) heat[h.dow][h.hour] += h.v;
    }

    const sections = visits
        ? { about: 0.97, writing: 0.56 + rand() * 0.1, contact: 0.29 + rand() * 0.06 }
        : { about: 0, writing: 0, contact: 0 };

    return {
        range: { key: range, from: new Date(win.from).toISOString(), to: new Date(Math.min(win.to, NOW)).toISOString(), tz: 'Asia/Kolkata' },
        generatedAt: new Date().toISOString(),
        since: new Date(SINCE).toISOString(),
        fieldsSince: { referrer: REFERRER_SINCE, outbound: REFERRER_SINCE },
        sample: visits,
        kpis: {
            visits: { value: visits, previous: prevVisits },
            medianVisibleSec: { value: median, previous: median === null ? null : previous(median, 10) },
            engagedRate: { value: engaged, previous: previous(engaged, 0.08) },
            readToEndRate: { value: readToEnd, previous: previous(readToEnd, 0.05) },
            contactClicks: { value: contactClicks, previous: prevVisits === null ? null : Math.round(prevVisits * (0.024 + rand() * 0.01)) },
        },
        series: { granularity: win.granularity, points },
        top: { sources, sourcesTotal: withSource, posts, postClicks, contacts, browsers },
        devices,
        sections,
        heatmap: heat,
    };
}

export function createMockSource(state = 'data') {
    const params = (query) => Object.fromEntries(new URLSearchParams(query));
    return {
        isMock: true,
        state,
        async fetch(query) {
            if (state === 'loading') return new Promise(() => {});
            if (state === 'offline' || state === 'offline-nosnap') {
                await delay(700);
                throw Object.assign(new Error('Sample offline state'), { kind: 'network' });
            }
            await delay(450);
            return summarize(params(query), { empty: state === 'empty', low: state === 'low' });
        },
        getSnapshot(query) {
            if (state !== 'offline') return null;
            const savedAt = Date.now() - (3 * 60 + 12) * 60e3;
            return { savedAt, data: { ...summarize(params(query)), generatedAt: new Date(savedAt).toISOString() } };
        },
        saveSnapshot() {},
    };
}
