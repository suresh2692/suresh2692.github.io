// Analytics storage: one SQLite row per visit, kept indefinitely.
//
// The browser re-sends its whole session every 15 seconds and on every click, so
// rows are upserted by sessionId: a visit is counted once however often it syncs.
// Uses Node's built-in node:sqlite (Node 22.13+), so the server has no npm dependencies.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const summaryV2 = require('./summaryV2');

const DB_PATH = process.env.ANALYTICS_DB_PATH || path.join(__dirname, '..', 'data', 'analytics.db');
const TIMELINE_HOURS = 7 * 24;
const HOUR = 60 * 60 * 1000;

const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;
const SECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SCREEN_SIZE = /^\d{1,5}x\d{1,5}$/;
const HOSTNAME = /^[a-z0-9.-]{1,253}$/;
const TRACK_KEY = /^(post|contact):[a-z0-9-]{1,60}$/;

let db = null;
let statements = null;

const open = () => {
    if (db) return db;
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new DatabaseSync(DB_PATH);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS sessions (
            session_id     TEXT PRIMARY KEY,
            page           TEXT NOT NULL,
            start_time     INTEGER NOT NULL,
            end_time       INTEGER,
            first_seen     INTEGER NOT NULL,
            last_seen      INTEGER NOT NULL,
            time_on_screen INTEGER NOT NULL DEFAULT 0,
            scroll_depth   INTEGER NOT NULL DEFAULT 0,
            screen_size    TEXT NOT NULL DEFAULT 'unknown',
            data           TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_first_seen ON sessions (first_seen);
    `);
    statements = {
        upsert: db.prepare(`
            INSERT INTO sessions (session_id, page, start_time, end_time, first_seen, last_seen,
                                  time_on_screen, scroll_depth, screen_size, data)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (session_id) DO UPDATE SET
                end_time       = excluded.end_time,
                last_seen      = excluded.last_seen,
                time_on_screen = MAX(sessions.time_on_screen, excluded.time_on_screen),
                scroll_depth   = MAX(sessions.scroll_depth, excluded.scroll_depth),
                data           = excluded.data
        `),
        all: db.prepare('SELECT time_on_screen, scroll_depth, screen_size, first_seen, data FROM sessions'),
        since: db.prepare('SELECT time_on_screen, scroll_depth, screen_size, first_seen, data FROM sessions WHERE first_seen >= ?'),
        // First visit ever, and the first one recorded with a referrer field ('' counts: it means direct).
        bounds: db.prepare(`
            SELECT MIN(first_seen) AS first,
                   MIN(CASE WHEN json_extract(data, '$.referrer') IS NOT NULL THEN first_seen END) AS referrerFirst
            FROM sessions
        `),
        ping: db.prepare('SELECT 1 AS ok'),
    };
    return db;
};

const close = () => {
    if (db) {
        db.close();
        db = null;
        statements = null;
    }
};

const clampInt = (value, min, max) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
};

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

class ValidationError extends Error {}

// Everything here is written by anonymous visitors on the public internet:
// keep only known fields, with bounded sizes.
const sanitizeSession = (session) => {
    if (!session || typeof session !== 'object' || Array.isArray(session)) {
        throw new ValidationError('payload must be an object');
    }
    if (typeof session.sessionId !== 'string' || !SESSION_ID.test(session.sessionId)) {
        throw new ValidationError('invalid sessionId');
    }
    const maxTime = Date.now() + HOUR;
    const clicks = Array.isArray(session.clicks) ? session.clicks.slice(-100) : [];
    const events = Array.isArray(session.events) ? session.events.slice(-200) : [];
    const sections = session.sections && typeof session.sections === 'object' && !Array.isArray(session.sections)
        ? Object.entries(session.sections).filter(([key]) => SECTION_ID.test(key)).slice(0, 30)
        : [];
    const device = session.deviceInfo && typeof session.deviceInfo === 'object' ? session.deviceInfo : {};
    const screenSize = SCREEN_SIZE.test(text(device.screenSize, 11)) ? device.screenSize : 'unknown';
    // Referrer: the referring site's hostname only ('' = none). Left out entirely by trackers
    // older than the field, so those visits count as "unknown", not "direct".
    const referrer = typeof session.referrer === 'string'
        ? (HOSTNAME.test(session.referrer.toLowerCase()) ? session.referrer.toLowerCase() : '')
        : undefined;

    const clean = {
        sessionId: session.sessionId,
        page: text(session.page, 200) || '/',
        startTime: clampInt(session.startTime, 0, maxTime),
        endTime: session.endTime ? clampInt(session.endTime, 0, maxTime) : null,
        timeOnScreen: clampInt(session.timeOnScreen, 0, 24 * 60 * 60),
        scrollDepth: clampInt(session.scrollDepth, 0, 100),
        screenSize,
        clicks: clicks.filter((c) => c && typeof c === 'object').map((c) => ({
            x: clampInt(c.x, 0, 100000),
            y: clampInt(c.y, 0, 100000),
            target: text(c.target, 32),
            text: text(c.text, 60),
            timestamp: clampInt(c.timestamp, 0, maxTime),
            ...(TRACK_KEY.test(text(c.track, 70)) ? { track: c.track } : {}),
        })),
        sections: Object.fromEntries(sections.map(([key, value]) => [key, {
            time: clampInt(value && value.time, 0, 24 * 60 * 60),
            enters: clampInt(value && value.enters, 0, 100000),
        }])),
        events: events.filter((e) => e && typeof e === 'object').map((e) => ({
            type: text(e.type, 32),
            timestamp: clampInt(e.timestamp, 0, maxTime),
            label: text(e.label, 60),
        })),
        deviceInfo: {
            userAgent: text(device.userAgent, 300),
            screenSize,
            language: text(device.language, 35),
            platform: text(device.platform, 50),
            ...(device.brave === true ? { brave: true } : {}),
        },
    };
    if (referrer !== undefined) clean.referrer = referrer;
    return clean;
};

const upsertSession = (payload) => {
    open();
    const s = sanitizeSession(payload);
    const now = Date.now();
    statements.upsert.run(
        s.sessionId, s.page, s.startTime || now, s.endTime, now, now,
        s.timeOnScreen, s.scrollDepth, s.screenSize,
        JSON.stringify({
            clicks: s.clicks, sections: s.sections, events: s.events, deviceInfo: s.deviceInfo,
            ...(s.referrer !== undefined ? { referrer: s.referrer } : {}),
        }),
    );
    return s.sessionId;
};

const ping = () => {
    open();
    return statements.ping.get().ok === 1;
};

const increment = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);

// Same shape the dashboard (insights.html) and the weekly report already read.
// `timeline` covers the last 7 days by hour (UTC); `daily` covers all time by UTC day.
const summarizeAnalytics = () => {
    open();
    const rows = statements.all.all();
    const timelineStart = Date.now() - TIMELINE_HOURS * HOUR;
    const screenSizes = new Map();
    const clickTargets = new Map();
    const sections = new Map();
    const timeline = new Map();
    const daily = new Map();
    let totalTime = 0;
    let totalScroll = 0;
    let totalClicks = 0;
    let firstSeen = null;

    for (const row of rows) {
        totalTime += row.time_on_screen;
        totalScroll += row.scroll_depth;
        increment(screenSizes, row.screen_size);
        if (firstSeen === null || row.first_seen < firstSeen) firstSeen = row.first_seen;

        let data = {};
        try {
            data = JSON.parse(row.data);
        } catch {
            data = {};
        }
        for (const click of data.clicks || []) {
            totalClicks += 1;
            increment(clickTargets, `${click.target}${click.text ? ` (${click.text.trim()})` : ''}`);
        }
        for (const [key, value] of Object.entries(data.sections || {})) {
            const entry = sections.get(key) || { time: 0, enters: 0 };
            entry.time += value.time || 0;
            entry.enters += value.enters || 0;
            sections.set(key, entry);
        }

        const iso = new Date(row.first_seen).toISOString();
        increment(daily, iso.slice(0, 10));
        if (row.first_seen >= timelineStart) increment(timeline, iso.slice(0, 13));
    }

    const count = rows.length;
    return {
        sessions: count,
        avgTimeOnScreen: count ? Math.round(totalTime / count) : 0,
        avgScrollDepth: count ? Math.round(totalScroll / count) : 0,
        totalClicks,
        screenSizes: Object.fromEntries(screenSizes),
        clickTargets: Object.fromEntries(clickTargets),
        sections: Object.fromEntries(sections),
        timeline: Object.fromEntries(timeline),
        daily: Object.fromEntries(daily),
        since: firstSeen ? new Date(firstSeen).toISOString() : null,
        generatedAt: new Date().toISOString(),
    };
};

// GET /v2/summary for one range (see shared/summaryV2.js). Reads only the rows the range
// and the period before it need.
const summarizeRange = (range, now = Date.now()) => {
    open();
    const { first, referrerFirst } = statements.bounds.get();
    const rows = statements.since.all(summaryV2.rowsFrom(range, now, first ?? null));
    return summaryV2.summarize(rows, { range, now, first: first ?? null, referrerSince: referrerFirst ?? null });
};

module.exports = {
    DB_PATH,
    ValidationError,
    upsertSession,
    summarizeAnalytics,
    summarizeRange,
    ping,
    close,
};
