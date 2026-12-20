// Insights dashboard: loads GET /v2/summary from the analytics API and renders it.
//
// insights.html?mock[=state] uses invented sample data instead (js/insights-mock.js), so the
// design can be reviewed before the API exists. States: data, loading, empty, low,
// offline, offline-nosnap.

import { fmt, el, columnChart, rankBars, meterList, heatmap, dataTable, onWidthChange } from './charts.js';

const RANGES = ['24h', '7d', '30d', '90d', 'all'];
const RANGE_TEXT = { '24h': 'last 24 hours', '7d': 'last 7 days', '30d': 'last 30 days', '90d': 'last 90 days', all: 'all time' };
const PREV_TEXT = { '24h': 'previous 24 hours', '7d': 'previous 7 days', '30d': 'previous 30 days', '90d': 'previous 90 days' };
const WIDER = { '24h': '7d', '7d': '30d', '30d': '90d', '90d': 'all' };
const TZ = 'Asia/Kolkata';
const LOW_SAMPLE = 30;      // below this, say the numbers are rough
const HEATMAP_MIN = 50;     // below this, the heatmap is noise
const TIMEOUT_MS = 8000;
const SNAPSHOT_KEY = 'insights_snapshots_v1';

const $ = (selector) => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const mockState = params.get('mock');

const state = {
    range: RANGES.includes(params.get('range')) ? params.get('range') : '30d',
    request: 0,
    loaded: false,
    offline: false,
    generatedAt: null,
};

const ui = {
    status: $('#status'),
    statusText: $('#status-text'),
    statusTime: $('#status-time'),
    banner: $('#banner'),
    bannerText: $('#banner-text'),
    retry: $('#retry'),
    filters: $('#filters'),
    sampleNote: $('#sample-note'),
    body: $('#dash-body'),
    kpis: $('#kpis'),
    previewFlag: $('#preview-flag'),
};

const cards = Object.fromEntries(
    ['visits', 'sources', 'posts', 'reach', 'contacts', 'devices', 'browsers', 'heatmap'].map((id) => {
        const root = document.getElementById(`card-${id}`);
        return [id, { root, sub: root.querySelector('.card-sub'), body: root.querySelector('.card-body'), table: root.querySelector('.table-view'), redraw: null }];
    })
);

// ---------- Data sources ----------

const apiSource = {
    isMock: false,
    async fetch(query) {
        const endpoint = (window.ANALYTICS_ENDPOINT || '').replace(/\/$/, '');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const response = await fetch(`${endpoint}/v2/summary?${query}`, { signal: controller.signal, cache: 'no-store' });
            if (response.status === 429) {
                throw Object.assign(new Error('rate limited'), { kind: 'rate' });
            }
            if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { kind: 'server', status: response.status });
            return await response.json();
        } catch (error) {
            if (!error.kind) error.kind = error.name === 'AbortError' ? 'timeout' : 'network';
            throw error;
        } finally {
            clearTimeout(timer);
        }
    },
    getSnapshot(query) {
        try {
            return JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '{}')[query] || null;
        } catch {
            return null;
        }
    },
    saveSnapshot(query, data) {
        try {
            const all = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '{}');
            all[query] = { savedAt: Date.now(), data };
            const newest = Object.entries(all).sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, 6);
            localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(Object.fromEntries(newest)));
        } catch {
            // Storage full or blocked: the dashboard still works, just without an offline copy.
        }
    },
};

let source = apiSource;

// ---------- Formatting helpers ----------

const text = (value) => document.createTextNode(value);
const sum = (values) => values.reduce((a, b) => a + b, 0);

// Keys are IST calendar strings from the API ("2026-12-17", "2026-12-17T14", "2026-12").
function keyDate(key) {
    const [datePart, hour] = key.split('T');
    const [y, m, d] = datePart.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d || 1, Number(hour || 0)));
}
const utcFormat = (options) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', ...options });
const fDayShort = utcFormat({ day: 'numeric', month: 'short' });
const fDayLong = utcFormat({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fMonthShort = utcFormat({ month: 'short' });
const fMonthLong = utcFormat({ month: 'long', year: 'numeric' });
const fWeekday = utcFormat({ weekday: 'short', day: 'numeric', month: 'short' });
const fIst = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const fIstDate = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
const fIstTime = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

function pointLabels(key, granularity) {
    const date = keyDate(key);
    const hh = String(date.getUTCHours()).padStart(2, '0');
    if (granularity === 'hour') {
        const next = String((date.getUTCHours() + 1) % 24).padStart(2, '0');
        return { short: `${hh}:00`, long: `${fWeekday.format(date)}, ${hh}:00–${next}:00` };
    }
    if (granularity === 'week') return { short: fDayShort.format(date), long: `Week of ${fDayLong.format(date)}` };
    if (granularity === 'month') return { short: fMonthShort.format(date), long: fMonthLong.format(date) };
    return { short: fDayShort.format(date), long: fDayLong.format(date) };
}

const GRANULARITY_TEXT = { hour: 'Per hour', day: 'Per day', week: 'Per week', month: 'Per month' };
const GRANULARITY_COLUMN = { hour: 'Hour (IST)', day: 'Day', week: 'Week', month: 'Month' };

function relativeTime(date) {
    if (!date) return '';
    const minutes = Math.round((Date.now() - date.getTime()) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    return `at ${fIstTime.format(date)}`;
}

// ---------- Status, banner, loading ----------

function setStatus(kind) {
    ui.status.dataset.state = kind;
    ui.statusText.textContent = kind === 'loading' ? 'Loading stats…' : kind === 'offline' ? 'Offline' : 'Live';
    updateStatusTime();
}

function updateStatusTime() {
    ui.statusTime.textContent = ui.status.dataset.state === 'live' && state.generatedAt
        ? `· updated ${relativeTime(state.generatedAt)}`
        : '';
}

function showBanner(error, snapshot) {
    if (!error) {
        ui.banner.hidden = true;
        return;
    }
    const what = {
        rate: 'The stats server is getting too many requests right now.',
        server: `The stats server had a problem (error ${error.status}).`,
        timeout: "The stats server didn't answer in time.",
    }[error.kind] || "Live stats are offline: the server that collects them isn't answering.";
    const then = snapshot
        ? ` Showing the last saved snapshot, from ${fIst.format(new Date(snapshot.savedAt))} IST.`
        : ' There is no saved snapshot for this view yet.';
    ui.bannerText.replaceChildren(el('strong', { text: 'Offline · ' }), text(what + then));
    ui.banner.hidden = false;
}

function setLoading(on) {
    if (!state.loaded) {
        ui.body.setAttribute('aria-busy', on ? 'true' : 'false');
        if (on) setStatus('loading');
        return;
    }
    // Refetch keeps the frame: dim the previous render instead of flashing skeletons.
    ui.body.classList.toggle('is-refreshing', on);
    ui.body.setAttribute('aria-busy', on ? 'true' : 'false');
}

function renderSkeleton() {
    for (const node of ui.kpis.querySelectorAll('.kpi')) {
        node.querySelector('.kpi-value').replaceChildren(el('span', { class: 'skel', 'aria-hidden': 'true' }));
        node.querySelector('.kpi-delta').textContent = '';
    }
    for (const [id, card] of Object.entries(cards)) {
        card.sub.textContent = '';
        card.body.replaceChildren(id === 'visits' || id === 'heatmap'
            ? el('span', { class: 'skel skel--chart', 'aria-hidden': 'true' })
            : el('div', { 'aria-hidden': 'true' }, [1, 2, 3, 4].map(() => el('span', { class: 'skel skel--line' }))));
    }
}

// ---------- Loading ----------

const query = () => new URLSearchParams({ range: state.range, tz: TZ }).toString();

function syncUrl() {
    const url = new URL(location.href);
    url.searchParams.set('range', state.range);
    url.searchParams.delete('device');   // old filter links
    url.searchParams.delete('source');
    history.replaceState(null, '', url);
}

async function load() {
    const id = ++state.request;
    const q = query();
    syncUrl();
    setLoading(true);
    // Only a failed fetch means "offline". A rendering bug must not pose as an outage,
    // so render() sits outside the catch and its errors reach the console.
    let data = null;
    let failure = null;
    try {
        data = await source.fetch(q);
    } catch (error) {
        failure = error;
    }
    try {
        if (id !== state.request) return;
        if (!failure) {
            source.saveSnapshot(q, data);
            state.offline = false;
            state.generatedAt = data.generatedAt ? new Date(data.generatedAt) : new Date();
            showBanner(null);
            render(data);
            setStatus('live');
        } else {
            state.offline = true;
            const snapshot = source.getSnapshot(q);
            showBanner(failure, snapshot);
            if (snapshot) render(snapshot.data);
            else renderOffline();
            setStatus('offline');
        }
    } finally {
        if (id === state.request) {
            state.loaded = true;
            setLoading(false);
        }
    }
}

// ---------- Rendering ----------

function render(data) {
    const visits = data.kpis.visits.value;

    if (visits > 0 && data.sample < LOW_SAMPLE) {
        const span = state.range === 'all' ? 'so far' : `in the ${RANGE_TEXT[state.range]}`;
        ui.sampleNote.textContent = `Based on only ${fmt.int(data.sample)} visits ${span}: treat trends and splits as rough.`;
        ui.sampleNote.hidden = false;
    } else {
        ui.sampleNote.hidden = true;
    }

    renderKpis(data);
    if (visits === 0) {
        renderEmpty();
        return;
    }
    renderVisits(data);
    renderSources(data);
    renderPosts(data);
    renderReach(data);
    renderContacts(data);
    renderDevices(data);
    renderBrowsers(data);
    renderHeatmap(data);
}

const KPI = {
    visits: { format: fmt.int, kind: 'count' },
    medianVisibleSec: { format: fmt.duration, kind: 'seconds' },
    engagedRate: { format: fmt.pct, kind: 'rate' },
    contactClicks: { format: fmt.int, kind: 'count' },
};

function deltaNodes(kind, current, previous) {
    if (state.range === 'all') return { dir: 'flat', nodes: [text('All time: nothing earlier to compare')] };
    if (current === null || current === undefined) return { dir: 'flat', nodes: [text('No visits to measure')] };
    if (previous === null || previous === undefined) {
        return { dir: 'flat', nodes: [text(`No data for the ${PREV_TEXT[state.range]}`)] };
    }
    const vs = `vs ${PREV_TEXT[state.range]}`;
    let diff;
    let shown;
    if (kind === 'count') {
        if (previous === 0) {
            return current === 0
                ? { dir: 'flat', nodes: [text(`Same as the ${PREV_TEXT[state.range]}`)] }
                : { dir: 'up', nodes: [text(`New: none in the ${PREV_TEXT[state.range]}`)] };
        }
        diff = (current - previous) / previous;
        shown = fmt.pct(Math.abs(diff));
        if (Math.round(diff * 100) === 0) return { dir: 'flat', nodes: [text(`No change ${vs}`)] };
    } else if (kind === 'rate') {
        diff = current - previous;
        const points = Math.round(Math.abs(diff) * 100);
        if (points === 0) return { dir: 'flat', nodes: [text(`No change ${vs}`)] };
        shown = `${points} ${points === 1 ? 'pt' : 'pts'}`;
    } else {
        diff = current - previous;
        if (Math.round(Math.abs(diff)) === 0) return { dir: 'flat', nodes: [text(`No change ${vs}`)] };
        shown = fmt.duration(Math.abs(diff));
    }
    const up = diff > 0;
    return {
        dir: up ? 'up' : 'down',
        nodes: [
            el('span', { 'aria-hidden': 'true', text: up ? '▲ ' : '▼ ' }),
            el('span', { class: 'sr-only', text: up ? 'Up ' : 'Down ' }),
            text(`${shown} ${vs}`),
        ],
    };
}

function renderKpis(data) {
    for (const node of ui.kpis.querySelectorAll('.kpi')) {
        const key = node.dataset.kpi;
        const { value, previous } = data.kpis[key] || {};
        const valueEl = node.querySelector('.kpi-value');
        const deltaEl = node.querySelector('.kpi-delta');
        valueEl.textContent = value === null || value === undefined ? '—' : KPI[key].format(value);
        const delta = deltaNodes(KPI[key].kind, value, previous);
        deltaEl.dataset.dir = delta.dir;
        deltaEl.replaceChildren(...delta.nodes);
    }
}

function setCard(id, { sub = '', draw = null, table = null, message = null }) {
    const card = cards[id];
    card.sub.textContent = sub;
    card.redraw = draw;
    if (message) card.body.replaceChildren(message);
    else if (draw) draw();
    card.table.replaceChildren(...(table ? [table] : []));
}

const cardMessage = (strong, rest = '', extra = null) =>
    el('div', { class: 'card-msg' }, el('p', {}, strong ? el('strong', { text: strong }) : null, rest ? text(` ${rest}`) : null), extra);

function note(host, message) {
    host.append(el('p', { class: 'card-note', text: message }));
}

function renderVisits(data) {
    const { granularity, points: raw } = data.series;
    const points = raw.map((p) => {
        const labels = pointLabels(p.t, granularity);
        return { value: p.visits, label: labels.long, short: labels.short };
    });
    const peak = points.reduce((best, p) => (p.value > best.value ? p : best), points[0]);
    const summary = `Visits ${GRANULARITY_TEXT[granularity].toLowerCase()}, ${RANGE_TEXT[state.range]}: ${fmt.int(sum(points.map((p) => p.value)))} in total, highest ${fmt.int(peak.value)} (${peak.label}).`;
    setCard('visits', {
        sub: `${GRANULARITY_TEXT[granularity]} · ${RANGE_TEXT[state.range]}${granularity === 'hour' ? ' · IST' : ''}`,
        draw: () => columnChart(cards.visits.body, { points, unit: 'visits', summary }),
        table: dataTable({
            caption: summary,
            columns: [{ label: GRANULARITY_COLUMN[granularity] }, { label: 'Visits', num: true }],
            rows: points.map((p) => [p.label, fmt.int(p.value)]),
        }),
    });
}

function rankCard(id, { rows, total, unit, shareOf, sub, title, emptyText, after }) {
    if (!rows.length) {
        setCard(id, { sub, message: cardMessage(null, emptyText) });
        return;
    }
    const top = rows[0];
    const summary = `${title}, ${RANGE_TEXT[state.range]}: ${rows.length} rows. Highest is ${top.label} with ${fmt.int(top.value)} ${unit}.`;
    setCard(id, {
        sub,
        draw: () => {
            rankBars(cards[id].body, { rows, total, unit, shareOf, summary });
            if (after) note(cards[id].body, after);
        },
        table: dataTable({
            caption: summary,
            columns: [{ label: title }, { label: unit[0].toUpperCase() + unit.slice(1), num: true }, { label: 'Share', num: true }],
            rows: rows.map((r) => [r.label, fmt.int(r.value), total ? fmt.pct(r.value / total) : '—']),
        }),
    });
}

function renderSources(data) {
    const rows = (data.top.sources || []).map((s) => ({
        label: s.key === 'direct' ? 'Direct / unknown' : s.key === 'other' ? 'Other' : s.key,
        value: s.visits,
        other: s.key === 'other',
    }));
    const since = data.fieldsSince?.referrer;
    const partial = since && new Date(data.range.from) < new Date(`${since}T00:00:00+05:30`);
    rankCard('sources', {
        rows,
        total: data.top.sourcesTotal ?? sum(rows.map((r) => r.value)),
        unit: 'visits',
        shareOf: 'of visits with a known source',
        sub: 'Referring site, domain only',
        title: 'Source',
        emptyText: 'No source data for this range yet.',
        after: partial ? `Collecting since ${fIstDate.format(new Date(`${since}T00:00:00+05:30`))}: earlier visits aren't counted here.` : null,
    });
}

function renderPosts(data) {
    rankCard('posts', {
        rows: (data.top.posts || []).map((p) => ({ label: p.label || p.key, value: p.clicks })),
        total: data.top.postClicks ?? sum((data.top.posts || []).map((p) => p.clicks)),
        unit: 'clicks',
        shareOf: 'of post clicks',
        sub: 'Clicks through to Medium',
        title: 'Post',
        emptyText: 'No post clicks in this range.',
    });
}

function renderContacts(data) {
    rankCard('contacts', {
        rows: (data.top.contacts || []).map((c) => ({ label: c.label || c.key, value: c.clicks })),
        total: data.kpis.contactClicks.value,
        unit: 'clicks',
        shareOf: 'of contact clicks',
        sub: 'Which contact links people use',
        title: 'Channel',
        emptyText: 'No contact clicks in this range.',
    });
}

function renderBrowsers(data) {
    const rows = (data.top.browsers || []).map((b) => ({ label: b.key, value: b.visits, other: b.key === 'Other' }));
    rankCard('browsers', {
        rows,
        total: data.kpis.visits.value,
        unit: 'visits',
        shareOf: 'of visits',
        sub: 'From the browser’s user agent',
        title: 'Browser',
        emptyText: 'No browser data for this range.',
    });
}

function renderReach(data) {
    const visits = data.kpis.visits.value;
    const rows = [['about', 'About'], ['writing', 'Writing'], ['contact', 'Contact']].map(([key, label]) => ({
        label,
        ratio: data.sections[key] || 0,
        count: Math.round((data.sections[key] || 0) * visits),
        of: visits,
    }));
    const summary = `Share of visits that reached each section, ${RANGE_TEXT[state.range]}: ${rows.map((r) => `${r.label} ${fmt.pct(r.ratio)}`).join(', ')}.`;
    setCard('reach', {
        sub: 'Share of visits that saw each section',
        draw: () => meterList(cards.reach.body, { rows, unit: 'visits', summary }),
        table: dataTable({
            caption: summary,
            columns: [{ label: 'Section' }, { label: 'Visits', num: true }, { label: 'Share', num: true }],
            rows: rows.map((r) => [r.label, fmt.int(r.count), fmt.pct(r.ratio)]),
        }),
    });
}

function renderDevices(data) {
    const rows = [['mobile', 'Mobile'], ['desktop', 'Desktop'], ['tablet', 'Tablet']]
        .map(([key, label]) => ({ label, value: data.devices?.[key] || 0 }))
        .sort((a, b) => b.value - a.value);
    rankCard('devices', {
        rows,
        total: sum(rows.map((r) => r.value)),
        unit: 'visits',
        shareOf: 'of visits',
        sub: 'By screen width',
        title: 'Device',
        emptyText: 'No device data for this range.',
        after: 'Mobile is under 768 px wide, tablet 768–1099 px, desktop 1100 px and up.',
    });
}

function renderHeatmap(data) {
    const visits = data.kpis.visits.value;
    if (!data.heatmap || visits < HEATMAP_MIN) {
        setCard('heatmap', {
            sub: 'Visits by day and hour, IST',
            message: cardMessage(`Needs at least ${HEATMAP_MIN} visits.`, `This view has ${fmt.int(visits)}, so a day-by-hour grid would be mostly noise. Try a longer range.`),
        });
        return;
    }
    const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    let best = { d: 0, h: 0, v: -1 };
    data.heatmap.forEach((row, d) => row.forEach((v, h) => { if (v > best.v) best = { d, h, v }; }));
    const summary = `Visits by weekday and hour (IST), ${RANGE_TEXT[state.range]}. Busiest hour: ${DAYS[best.d]} ${String(best.h).padStart(2, '0')}:00 with ${fmt.int(best.v)} visits.`;
    setCard('heatmap', {
        sub: `Visits by day and hour, IST · ${RANGE_TEXT[state.range]}`,
        draw: () => heatmap(cards.heatmap.body, { matrix: data.heatmap, unit: 'visits', summary }),
        table: dataTable({
            caption: summary,
            columns: [{ label: 'Day' }, ...Array.from({ length: 24 }, (_, h) => ({ label: String(h).padStart(2, '0'), num: true }))],
            rows: data.heatmap.map((row, d) => [DAYS[d].slice(0, 3), ...row.map((v) => String(v))]),
        }),
    });
}

function renderEmpty() {
    const wider = WIDER[state.range];
    const button = wider
        ? el('button', { type: 'button', class: 'btn btn--small', text: `Show the ${RANGE_TEXT[wider]}` })
        : null;
    button?.addEventListener('click', () => {
        state.range = wider;
        ui.filters.elements.range.value = wider;
        load();
    });
    setCard('visits', { sub: RANGE_TEXT[state.range], message: cardMessage(`No visits in the ${RANGE_TEXT[state.range]}.`, '', button) });
    for (const id of ['sources', 'posts', 'reach', 'contacts', 'devices', 'browsers', 'heatmap']) {
        setCard(id, { message: cardMessage(null, 'Nothing to show for this range.') });
    }
}

function renderOffline() {
    ui.sampleNote.hidden = true;
    for (const node of ui.kpis.querySelectorAll('.kpi')) {
        node.querySelector('.kpi-value').textContent = '—';
        node.querySelector('.kpi-delta').textContent = '';
    }
    const retry = el('button', { type: 'button', class: 'btn btn--small', text: 'Try again' });
    retry.addEventListener('click', () => load());
    setCard('visits', { message: cardMessage('Stats are offline right now.', 'The server that collects them isn’t answering. Try again in a few minutes.', retry) });
    for (const id of ['sources', 'posts', 'reach', 'contacts', 'devices', 'browsers', 'heatmap']) {
        setCard(id, { message: cardMessage(null, 'Offline.') });
    }
}

// ---------- Start ----------

async function init() {
    if (mockState !== null) {
        const { createMockSource } = await import('./insights-mock.js');
        source = createMockSource(mockState || 'data');
        ui.previewFlag.hidden = false;
        document.title = `Preview · ${document.title}`;
    }

    ui.filters.elements.range.value = state.range;

    ui.filters.addEventListener('submit', (event) => event.preventDefault());
    ui.filters.addEventListener('change', (event) => {
        const { name, value } = event.target;
        if (name === 'range') {
            state[name] = value;
            load();
        }
    });
    ui.retry.addEventListener('click', () => load());

    for (const card of Object.values(cards)) onWidthChange(card.body, () => card.redraw?.());

    renderSkeleton();
    await load();

    setInterval(updateStatusTime, 30000);
    if (!source.isMock) {
        setInterval(() => {
            if (document.visibilityState === 'visible' && !state.offline) load();
        }, 60000);
    }
}

init();
