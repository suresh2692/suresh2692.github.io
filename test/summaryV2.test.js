// Tests for GET /v2/summary: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The store and server read these when first required.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-test-'));
process.env.ANALYTICS_DB_PATH = path.join(tmp, 'analytics.db');
process.env.ANALYTICS_ALLOWED_ORIGINS = 'https://suresh2692.github.io';

const { windowFor, summarize, parseVisit, sourceOf, clickKey, browserOf } = require('../shared/summaryV2');
const store = require('../shared/analyticsStore');
const { server } = require('../server/analytics-server');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
// 19 Dec 2026, 16:40 IST (a Saturday).
const NOW = Date.parse('2026-12-19T11:10:00Z');

const row = (t, { seconds = 20, scroll = 60, size = '1440x900', ua = CHROME, clicks = [], sections = { about: { time: 5, enters: 1 } }, referrer, brave } = {}) => ({
    first_seen: t,
    time_on_screen: seconds,
    scroll_depth: scroll,
    screen_size: size,
    data: JSON.stringify({
        clicks,
        sections,
        events: [],
        deviceInfo: { userAgent: ua, ...(brave ? { brave: true } : {}) },
        ...(referrer !== undefined ? { referrer } : {}),
    }),
});

test.after(() => {
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('windows line up with IST hours, days and weeks', () => {
    const h24 = windowFor('24h', NOW);
    assert.equal(new Date(h24.to).toISOString(), '2026-12-19T11:30:00.000Z');        // 17:00 IST
    assert.equal(h24.to - h24.from, 24 * HOUR);

    const d7 = windowFor('7d', NOW);
    assert.equal(new Date(d7.to).toISOString(), '2026-12-19T18:30:00.000Z');         // midnight IST
    assert.equal(new Date(d7.from).toISOString(), '2026-12-12T18:30:00.000Z');

    const w13 = windowFor('90d', NOW);
    assert.equal(new Date(w13.from + 5.5 * HOUR).getUTCDay(), 1);                     // starts on a Monday, IST
    assert.equal((w13.to - w13.from) / DAY, 91);
});

test('"all" picks a step that suits the history', () => {
    assert.equal(windowFor('all', NOW, NOW - 3 * DAY).granularity, 'day');
    assert.equal(windowFor('all', NOW, NOW - 200 * DAY).granularity, 'week');
    assert.equal(windowFor('all', NOW, NOW - 900 * DAY).granularity, 'month');
    assert.equal(windowFor('all', NOW, null).granularity, 'day');
});

test('bots are left out', () => {
    assert.equal(parseVisit(row(NOW, { ua: 'Mozilla/5.0 (X11) HeadlessChrome/146.0 Safari/537.36' })), null);
    assert.equal(parseVisit(row(NOW, { ua: 'Googlebot/2.1' })), null);
    assert.equal(parseVisit(row(NOW, { ua: '' })), null);
    assert.ok(parseVisit(row(NOW)));
});

test('clicks: data-track keys first, then the old page\'s link text', () => {
    assert.equal(clickKey({ track: 'post:docker-to-kubernetes', text: '' }), 'post:docker-to-kubernetes');
    assert.equal(clickKey({ track: 'javascript:alert(1)', text: 'GITHUB' }), 'contact:github');
    assert.equal(clickKey({ text: 'STACK OVERFLOW' }), 'contact:stackoverflow');
    assert.equal(clickKey({ text: 'TWITTER' }), 'contact:x');
    assert.equal(clickKey({ text: 'Kubernetes Architecture: ' }), 'post:kubernetes-architecture');
    assert.equal(clickKey({ text: 'VIEW INSIGHTS' }), null);
    assert.equal(clickKey({ text: 'Real-time Analytics' }), null);
});

test('devices come from viewport width; browsers from the user agent', () => {
    assert.equal(parseVisit(row(NOW, { size: '390x844' })).device, 'mobile');
    assert.equal(parseVisit(row(NOW, { size: '820x1180' })).device, 'tablet');
    assert.equal(parseVisit(row(NOW, { size: '1440x900' })).device, 'desktop');
    assert.equal(parseVisit(row(NOW, { size: 'unknown' })).device, null);
    assert.equal(browserOf(IPHONE), 'Safari');
    assert.equal(browserOf(CHROME), 'Chrome');
    assert.equal(browserOf(`${CHROME} Edg/146.0`), 'Edge');
    assert.equal(parseVisit(row(NOW, { brave: true })).browser, 'Brave');
});

test('referrers are grouped by site; missing means unknown, not direct', () => {
    assert.equal(sourceOf(''), 'direct');
    assert.equal(sourceOf('www.google.co.in'), 'google.com');
    assert.equal(sourceOf('lnkd.in'), 'linkedin.com');
    assert.equal(sourceOf('suresh2692.medium.com'), 'medium.com');
    assert.equal(parseVisit(row(NOW)).source, undefined);
    assert.equal(parseVisit(row(NOW, { referrer: '' })).source, 'direct');
});

test('summary: KPIs, previous period, zero-filled series and top lists', () => {
    const today = NOW - HOUR;
    const lastWeek = NOW - 8 * DAY;
    const rows = [
        row(today, { seconds: 4, scroll: 10, referrer: 'www.linkedin.com', clicks: [{ text: 'GITHUB' }, { track: 'contact:github' }] }),
        row(today, { seconds: 30, scroll: 10, size: '390x844', ua: IPHONE, referrer: '' }),
        row(today, { seconds: 2, scroll: 0, clicks: [{ track: 'post:fastapi-in-action' }] }),
        row(today - DAY, { seconds: 8, scroll: 80, sections: { about: { time: 3, enters: 1 }, projects: { time: 9, enters: 1 } } }),
        row(lastWeek, { seconds: 60 }),
        row(today, { ua: 'Googlebot/2.1' }),
    ];
    const s = summarize(rows, { range: '7d', now: NOW, first: lastWeek, referrerSince: today });

    assert.equal(s.sample, 4);
    assert.deepEqual(s.kpis.visits, { value: 4, previous: 1 });
    assert.equal(s.kpis.medianVisibleSec.value, 6);                  // 2, 4, 8, 30
    assert.equal(s.kpis.engagedRate.value, 1);                       // a click, 30 s, a click, 80% scroll
    assert.deepEqual(s.kpis.contactClicks, { value: 1, previous: 0 }); // GitHub twice in one visit = 1

    assert.equal(s.series.granularity, 'day');
    assert.equal(s.series.points.length, 7);
    assert.equal(s.series.points.at(-1).t, '2026-12-19');
    assert.equal(s.series.points.at(-1).visits, 3);
    assert.equal(s.series.points.reduce((a, p) => a + p.visits, 0), 4);

    assert.deepEqual(s.top.sources, [{ key: 'direct', visits: 1 }, { key: 'linkedin.com', visits: 1 }]);
    assert.equal(s.top.sourcesTotal, 2);
    assert.equal(s.fieldsSince.referrer, '2026-12-19');
    assert.deepEqual(s.top.posts, [{ key: 'post:fastapi-in-action', label: 'FastAPI in Action: Seamlessly Deploy ML Models', clicks: 1 }]);
    assert.deepEqual(s.top.contacts, [{ key: 'contact:github', label: 'GitHub', clicks: 1 }]);
    assert.deepEqual(s.top.browsers, [{ key: 'Chrome', visits: 3 }, { key: 'Safari', visits: 1 }]);
    assert.deepEqual(s.devices, { mobile: 1, tablet: 0, desktop: 3 });
    assert.equal(s.sections.about, 1);
    assert.equal(s.sections.writing, 0.25);
    assert.equal(s.heatmap, null);
    assert.equal(s.range.to, new Date(NOW).toISOString());
});

test('summary: heatmap from 50 visits, in IST; "all" has no previous period', () => {
    const rows = Array.from({ length: 50 }, () => row(Date.parse('2026-12-18T04:00:00Z')));   // Fri 09:30 IST
    const s = summarize(rows, { range: '30d', now: NOW, first: rows[0].first_seen });
    assert.equal(s.heatmap.length, 7);
    assert.equal(s.heatmap[4][9], 50);
    const all = summarize(rows, { range: 'all', now: NOW, first: rows[0].first_seen });
    assert.equal(all.kpis.visits.previous, null);
    assert.equal(all.series.points.reduce((a, p) => a + p.visits, 0), 50);
});

test('summary: an empty database still answers', () => {
    const s = summarize([], { range: '24h', now: NOW });
    assert.equal(s.sample, 0);
    assert.equal(s.series.points.length, 24);
    assert.equal(s.kpis.medianVisibleSec.value, null);
    assert.equal(s.since, null);
});

test('store keeps referrer and click keys, and drops bad ones', () => {
    const base = { startTime: NOW, deviceInfo: { userAgent: CHROME, screenSize: '1440x900' }, timeOnScreen: 12 };
    store.upsertSession({ ...base, sessionId: 'aaaaaaaa-1', referrer: 'WWW.LinkedIn.com', clicks: [{ track: 'post:docker-to-kubernetes', text: '' }, { track: '<script>', text: 'x' }] });
    store.upsertSession({ ...base, sessionId: 'aaaaaaaa-2', referrer: 'not a host!' });
    store.upsertSession({ ...base, sessionId: 'aaaaaaaa-3' });                    // an older tracker: no referrer field

    const s = store.summarizeRange('24h');
    assert.equal(s.sample, 3);
    assert.deepEqual(s.top.sources, [{ key: 'direct', visits: 1 }, { key: 'linkedin.com', visits: 1 }]);
    assert.equal(s.top.posts[0].key, 'post:docker-to-kubernetes');
    assert.equal(s.top.postClicks, 1);
});

test('GET /v2/summary: validates input and sends CORS only to the site', async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const ok = await fetch(`${base}/v2/summary?range=7d&tz=Asia/Kolkata`, { headers: { Origin: 'https://suresh2692.github.io' } });
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get('access-control-allow-origin'), 'https://suresh2692.github.io');
        assert.equal((await ok.json()).series.points.length, 7);

        const other = await fetch(`${base}/v2/summary?range=7d`, { headers: { Origin: 'https://example.com' } });
        assert.equal(other.headers.get('access-control-allow-origin'), null);

        assert.equal((await fetch(`${base}/v2/summary?range=1y`)).status, 400);
        assert.equal((await fetch(`${base}/v2/summary?range=7d&tz=UTC`)).status, 400);
        assert.equal((await fetch(`${base}/metrics`)).status, 200);              // the old endpoint stays
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
