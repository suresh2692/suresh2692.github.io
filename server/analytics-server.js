// Analytics API for the portfolio site. No npm dependencies: node:http + node:sqlite.
//
//   POST /collect      one visit's session snapshot (upserted by sessionId)
//   GET  /v2/summary   ?range=24h|7d|30d|90d|all&tz=Asia/Kolkata: the Live stats page (insights.html)
//   GET  /metrics      all-time totals in the old shape (scripts/weeklyReport.js still reads it)
//   GET  /health       liveness/readiness
//
// Settings (environment):
//   ANALYTICS_PORT             default 4000
//   ANALYTICS_HOST             default 0.0.0.0
//   ANALYTICS_DB_PATH          default ./data/analytics.db
//   ANALYTICS_ALLOWED_ORIGINS  comma-separated; default https://suresh2692.github.io
//   ANALYTICS_RATE_LIMIT       POSTs per client per minute; default 60
//   ANALYTICS_TRUST_PROXY      "true" when behind a reverse proxy (Tailscale Funnel):
//                              the client IP is then the last X-Forwarded-For entry

const http = require('http');
const { upsertSession, summarizeAnalytics, summarizeRange, ping, close, ValidationError, DB_PATH } = require('../shared/analyticsStore');
const { RANGES, TZ } = require('../shared/summaryV2');

const PORT = Number(process.env.ANALYTICS_PORT || 4000);
const HOST = process.env.ANALYTICS_HOST || '0.0.0.0';
const ALLOWED_ORIGINS = new Set(
    (process.env.ANALYTICS_ALLOWED_ORIGINS || 'https://suresh2692.github.io')
        .split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
);
const RATE_LIMIT = Number(process.env.ANALYTICS_RATE_LIMIT || 60);
const TRUST_PROXY = process.env.ANALYTICS_TRUST_PROXY === 'true';
const MAX_BODY_BYTES = 64 * 1024;
const METRICS_CACHE_MS = 30 * 1000;

const rateWindows = new Map();
let metricsCache = { at: 0, body: null };
const summaryCache = new Map();   // range -> { at, body }: at most one entry per range

const clientIp = (req) => {
    if (TRUST_PROXY) {
        const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
        if (forwarded.length) return forwarded[forwarded.length - 1];
    }
    return req.socket.remoteAddress || 'unknown';
};

const rateLimited = (ip) => {
    const minute = Math.floor(Date.now() / 60000);
    const entry = rateWindows.get(ip);
    if (!entry || entry.minute !== minute) {
        rateWindows.set(ip, { minute, count: 1 });
        return false;
    }
    entry.count += 1;
    return entry.count > RATE_LIMIT;
};

setInterval(() => {
    const minute = Math.floor(Date.now() / 60000);
    for (const [ip, entry] of rateWindows) {
        if (entry.minute !== minute) rateWindows.delete(ip);
    }
}, 60000).unref();

const corsHeaders = (req) => {
    const origin = req.headers.origin;
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
    };
};

const send = (req, res, status, body, extraHeaders = {}) => {
    const headers = {
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        ...corsHeaders(req),
        ...extraHeaders,
    };
    if (body === undefined) {
        res.writeHead(status, headers);
        res.end();
        return;
    }
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(payload);
};

const tooLarge = () => Object.assign(new Error('payload too large'), { status: 413 });

const readBody = (req) => new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
        reject(tooLarge());
        return;
    }
    let size = 0;
    let overflow = false;
    const chunks = [];
    req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            overflow = true;
            chunks.length = 0;
            return;
        }
        if (!overflow) chunks.push(chunk);
    });
    req.on('end', () => (overflow ? reject(tooLarge()) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
});

const handleCollect = async (req, res) => {
    // Browsers always send Origin on cross-origin POSTs (fetch and sendBeacon).
    if (!ALLOWED_ORIGINS.has(req.headers.origin)) return send(req, res, 403, { error: 'origin not allowed' });
    if (rateLimited(clientIp(req))) return send(req, res, 429, { error: 'too many requests' }, { 'Retry-After': '60' });

    let payload;
    try {
        // Sent as text/plain by the site (no CORS preflight), so parse whatever arrives as JSON.
        payload = JSON.parse(await readBody(req));
    } catch (error) {
        if (error.status === 413) return send(req, res, 413, { error: error.message }, { Connection: 'close' });
        return send(req, res, 400, { error: 'invalid JSON' });
    }
    try {
        upsertSession(payload);
    } catch (error) {
        if (error instanceof ValidationError) return send(req, res, 400, { error: error.message });
        throw error;
    }
    return send(req, res, 204);
};

const handleMetrics = (req, res) => {
    const now = Date.now();
    if (!metricsCache.body || now - metricsCache.at > METRICS_CACHE_MS) {
        metricsCache = { at: now, body: JSON.stringify(summarizeAnalytics()) };
    }
    return send(req, res, 200, metricsCache.body);
};

const handleSummary = (req, res, params) => {
    const range = params.get('range') || '30d';
    const tz = params.get('tz') || TZ;
    if (!RANGES.includes(range)) return send(req, res, 400, { error: `range must be one of ${RANGES.join(', ')}` });
    if (tz !== TZ) return send(req, res, 400, { error: `tz must be ${TZ}` });
    const now = Date.now();
    const cached = summaryCache.get(range);
    if (cached && now - cached.at <= METRICS_CACHE_MS) return send(req, res, 200, cached.body);
    const body = JSON.stringify(summarizeRange(range, now));
    summaryCache.set(range, { at: now, body });
    return send(req, res, 200, body);
};

const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    try {
        if (req.method === 'OPTIONS') return send(req, res, 204);
        if (pathname === '/collect' && req.method === 'POST') return await handleCollect(req, res);
        if (pathname === '/v2/summary' && req.method === 'GET') return handleSummary(req, res, searchParams);
        if (pathname === '/metrics' && req.method === 'GET') return handleMetrics(req, res);
        if (pathname === '/health' && req.method === 'GET') {
            return send(req, res, 200, { status: ping() ? 'ok' : 'degraded', timestamp: new Date().toISOString() });
        }
        return send(req, res, 404, { error: 'not found' });
    } catch (error) {
        console.error(`[analytics] ${req.method} ${pathname} failed:`, error);
        if (!res.headersSent) send(req, res, 500, { error: 'internal error' });
        else res.destroy();
    }
});

server.requestTimeout = 15 * 1000;
server.headersTimeout = 10 * 1000;

if (require.main === module) {
    ping();
    server.listen(PORT, HOST, () => {
        console.log(`[analytics] listening on ${HOST}:${PORT}, db ${DB_PATH}, origins ${[...ALLOWED_ORIGINS].join(' ')}`);
    });
    const shutdown = (signal) => {
        console.log(`[analytics] ${signal}: shutting down`);
        server.close(() => {
            close();
            process.exit(0);
        });
        setTimeout(() => process.exit(0), 5000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { server };
