// Small, dependency-free chart pieces for insights.html (replaces Chart.js).
//
// Every chart: thin marks in one hue, hairline grid, values in text ink, a hover
// tooltip that keyboard focus also opens (arrow keys move between marks), and an
// accessible summary. Labels can come from visitors (referrer domains), so text
// always goes in through textContent, never innerHTML.

const SVG_NS = 'http://www.w3.org/2000/svg';
const numberFormat = new Intl.NumberFormat('en-IN');
const compactFormat = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

export const fmt = {
    int: (n) => numberFormat.format(Math.round(n)),
    compact: (n) => (Math.abs(n) >= 10000 ? compactFormat.format(n) : numberFormat.format(Math.round(n))),
    pct: (ratio) => `${Math.round(ratio * 100)}%`,
    duration(seconds) {
        const s = Math.round(seconds);
        if (s < 60) return `${s}s`;
        return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
    },
};

export function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'text') node.textContent = value;
        else if (key === 'class') node.className = value;
        else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
}

function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
}

// Clean axis ticks for counts: steps of 1, 2 or 5 × 10^n, never fractional.
function niceTicks(max, count) {
    if (max <= 0) return [0, 1];
    const raw = max / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const norm = raw / magnitude;
    const step = Math.max(1, (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * magnitude);
    const top = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = 0; v <= top; v += step) ticks.push(v);
    return ticks;
}

// One tooltip per chart, positioned inside the chart's host (which is position: relative).
function tooltip(host) {
    const tip = el('div', { class: 'viz-tip', 'aria-hidden': 'true', hidden: true });
    host.append(tip);
    return {
        show(lines, anchor) {
            tip.replaceChildren(...lines.map((line, i) => el(i === 0 ? 'strong' : 'span', { text: line })));
            tip.hidden = false;
            const maxLeft = Math.max(0, host.clientWidth - tip.offsetWidth);
            const left = Math.max(0, Math.min(anchor.x - tip.offsetWidth / 2, maxLeft));
            let top = anchor.y - tip.offsetHeight - 10;
            if (top < -6) top = anchor.y + 22;
            tip.style.left = `${left}px`;
            tip.style.top = `${top}px`;
        },
        hide() { tip.hidden = true; },
    };
}

function anchorOf(node, host) {
    const r = node.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    return { x: r.left - h.left + r.width / 2, y: r.top - h.top };
}

// Makes `target` focusable; arrow keys move an active index across `count` marks.
function rover(target, count, { axis = 'x', cols = 1, onMove, onLeave }) {
    let index = -1;
    target.tabIndex = 0;
    target.classList.add('viz-focus');
    const go = (next) => {
        if (next < 0 || next >= count) return;
        index = next;
        onMove(index);
    };
    target.addEventListener('keydown', (event) => {
        const start = index < 0;
        // Lists and rows accept any arrow (left/up = previous, right/down = next).
        const moves = axis === 'grid'
            ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }
            : { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
        if (event.key in moves) go(start ? 0 : index + moves[event.key]);
        else if (event.key === 'Home') go(0);
        else if (event.key === 'End') go(count - 1);
        else if (event.key === 'Escape') { index = -1; onLeave(); }
        else return;
        event.preventDefault();
    });
    target.addEventListener('blur', () => { index = -1; onLeave(); });
    return { set(i) { index = i; } };
}

// Column with a 4px rounded data end and a square foot on the baseline.
function columnPath(x, yTop, w, h, r) {
    if (h < 0.5) return '';
    const rr = Math.min(r, w / 2, h);
    const yBase = yTop + h;
    return `M${x},${yBase}V${yTop + rr}Q${x},${yTop} ${x + rr},${yTop}H${x + w - rr}Q${x + w},${yTop} ${x + w},${yTop + rr}V${yBase}Z`;
}

/**
 * Column chart for counts over time.
 * points: [{ value, label (long, for tooltip/table), short (axis) }]
 */
export function columnChart(host, { points, unit, summary }) {
    host.replaceChildren();
    const width = Math.max(240, Math.floor(host.clientWidth));
    const padL = 34, padR = 6, padT = 24, axisH = 26;
    const plotH = width < 480 ? 150 : 200;
    const height = padT + plotH + axisH;
    const max = Math.max(0, ...points.map((p) => p.value));
    const ticks = niceTicks(max, 4);
    const top = ticks[ticks.length - 1];
    const y = (v) => padT + plotH - (v / top) * plotH;

    const root = svgEl('svg', {
        class: 'viz-svg', width, height, viewBox: `0 0 ${width} ${height}`,
        role: 'img', 'aria-label': summary,
    });

    for (const t of ticks) {
        root.append(svgEl('line', { class: t === 0 ? 'viz-base' : 'viz-grid', x1: padL, x2: width - padR, y1: y(t), y2: y(t) }));
        const label = svgEl('text', { class: 'viz-tick', x: padL - 6, y: y(t) + 4, 'text-anchor': 'end' });
        label.textContent = fmt.compact(t);
        root.append(label);
    }

    const slot = (width - padL - padR) / points.length;
    const barWidth = Math.max(1, Math.min(24, slot * 0.7, slot - 2));
    const bars = points.map((p, i) => {
        const x = padL + i * slot + (slot - barWidth) / 2;
        const node = svgEl('path', { class: 'viz-col', d: columnPath(x, y(p.value), barWidth, (p.value / top) * plotH, 4) });
        root.append(node);
        return { node, cx: x + barWidth / 2, top: y(p.value) };
    });

    const maxLabels = Math.max(2, Math.floor((width - padL - padR) / 72));
    const every = Math.ceil(points.length / maxLabels);
    points.forEach((p, i) => {
        if (i % every !== 0) return;
        const label = svgEl('text', { class: 'viz-tick', x: bars[i].cx, y: padT + plotH + 17, 'text-anchor': 'middle' });
        label.textContent = p.short;
        root.append(label);
    });

    // Direct label on the peak only; the axis, tooltip and table carry the rest.
    if (max > 0) {
        const i = points.findIndex((p) => p.value === max);
        const peak = svgEl('text', { class: 'viz-label', x: bars[i].cx, y: bars[i].top - 7, 'text-anchor': 'middle' });
        peak.textContent = fmt.int(max);
        root.append(peak);
    }

    host.append(root);
    const tip = tooltip(host);
    const activate = (i) => {
        bars.forEach((b, j) => b.node.classList.toggle('is-active', j === i));
        tip.show([`${fmt.int(points[i].value)} ${unit}`, points[i].label],
            { x: bars[i].cx, y: Math.min(bars[i].top, padT + plotH - 2) });
    };
    const clear = () => {
        bars.forEach((b) => b.node.classList.remove('is-active'));
        tip.hide();
    };
    const nav = rover(root, points.length, { axis: 'x', onMove: activate, onLeave: clear });
    root.addEventListener('pointermove', (event) => {
        const rect = root.getBoundingClientRect();
        const x = (event.clientX - rect.left) * (width / rect.width);
        const i = Math.floor((x - padL) / slot);
        if (i >= 0 && i < points.length) { nav.set(i); activate(i); } else clear();
    });
    root.addEventListener('pointerleave', clear);
}

function wireList(host, list, items, markSelector, linesFor) {
    const tip = tooltip(host);
    const activate = (i) => {
        items.forEach((item, j) => item.classList.toggle('is-active', j === i));
        tip.show(linesFor(i), anchorOf(items[i].querySelector(markSelector) || items[i], host));
    };
    const clear = () => {
        items.forEach((item) => item.classList.remove('is-active'));
        tip.hide();
    };
    const nav = rover(list, items.length, { axis: 'y', onMove: activate, onLeave: clear });
    items.forEach((item, i) => item.addEventListener('pointerenter', () => { nav.set(i); activate(i); }));
    list.addEventListener('pointerleave', clear);
}

/**
 * Ranked horizontal bars, largest first, one hue; value printed at each bar's tip.
 * rows: [{ label, value, other? }]; total and shareOf feed the tooltip's second line.
 */
export function rankBars(host, { rows, total, unit, shareOf, summary }) {
    host.replaceChildren();
    const max = Math.max(1, ...rows.map((r) => r.value));
    const list = el('ol', { class: 'rank', 'aria-label': summary });
    const items = rows.map((row) => {
        const item = el('li', { class: row.other ? 'rank__row rank__row--other' : 'rank__row' },
            el('span', { class: 'rank__label', text: row.label, title: row.label }),
            el('span', { class: 'rank__track' },
                el('span', { class: row.value > 0 ? 'rank__bar' : 'rank__bar is-zero', style: `--f:${(row.value / max).toFixed(4)}` }),
                el('span', { class: 'rank__value', text: fmt.int(row.value) })));
        list.append(item);
        return item;
    });
    host.append(list);
    wireList(host, list, items, '.rank__bar', (i) => [
        `${fmt.int(rows[i].value)} ${unit}`,
        `${rows[i].label} · ${total ? fmt.pct(rows[i].value / total) : '0%'} ${shareOf}`,
    ]);
}

/**
 * Meter list: one ratio per named row, each against its own whole (track = lighter blue).
 * rows: [{ label, ratio, count, of }]
 */
export function meterList(host, { rows, unit, summary }) {
    host.replaceChildren();
    const list = el('ul', { class: 'meter', 'aria-label': summary });
    const items = rows.map((row) => {
        const item = el('li', { class: 'meter__row' },
            el('span', { class: 'meter__label', text: row.label }),
            el('span', { class: 'meter__track' },
                el('span', { class: 'meter__fill', style: `--f:${Math.max(0, Math.min(1, row.ratio)).toFixed(4)}` })),
            el('span', { class: 'meter__value', text: fmt.pct(row.ratio) }));
        list.append(item);
        return item;
    });
    host.append(list);
    wireList(host, list, items, '.meter__fill', (i) => [
        `${fmt.pct(rows[i].ratio)} of ${unit}`,
        `${rows[i].label} · ${fmt.int(rows[i].count)} of ${fmt.int(rows[i].of)}`,
    ]);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const heatLevel = (v, max) => (v <= 0 || max <= 0 ? 0 : Math.min(6, 1 + Math.floor((v / max) * 5.999)));

/**
 * Day-of-week × hour heatmap (rows Mon..Sun, 24 columns, IST). On narrow cards the
 * hours fold into 3-hour blocks so cells stay big enough to read and tap.
 */
export function heatmap(host, { matrix, unit, summary }) {
    host.replaceChildren();
    const span = host.clientWidth < 560 ? 3 : 1;
    const cols = 24 / span;
    const grid = matrix.map((row) => Array.from({ length: cols },
        (_, c) => row.slice(c * span, c * span + span).reduce((a, b) => a + b, 0)));
    const max = Math.max(0, ...grid.flat());

    const wrap = el('div', { class: 'heat', style: `--cols:${cols}`, role: 'img', 'aria-label': summary });
    wrap.append(el('span'));
    for (let c = 0; c < cols; c++) {
        const hour = c * span;
        wrap.append(el('span', { class: 'heat__hour', text: span > 1 || hour % 3 === 0 ? String(hour).padStart(2, '0') : '' }));
    }
    const cells = [];
    grid.forEach((row, d) => {
        wrap.append(el('span', { class: 'heat__day', text: DAYS[d] }));
        row.forEach((value, c) => {
            const node = el('span', { class: 'heat__cell', style: `background:var(--heat-${heatLevel(value, max)})` });
            wrap.append(node);
            cells.push({ node, d, c, value });
        });
    });

    const legend = el('div', { class: 'heat-legend', 'aria-hidden': 'true' },
        el('i', { style: 'background:var(--heat-0)' }), el('span', { text: 'none' }),
        el('span', { class: 'gap', text: 'fewer' }),
        [1, 2, 3, 4, 5, 6].map((n) => el('i', { style: `background:var(--heat-${n})` })),
        el('span', { text: 'more' }),
        el('span', { class: 'gap', text: `· darkest = ${fmt.int(max)} ${unit} per ${span > 1 ? '3 hours' : 'hour'}` }));
    host.append(wrap, legend);

    const tip = tooltip(host);
    const label = (cell) => {
        const from = cell.c * span;
        return `${DAYS[cell.d]} ${String(from).padStart(2, '0')}:00–${String(from + span).padStart(2, '0')}:00 IST`;
    };
    const activate = (i) => {
        cells.forEach((cell, j) => cell.node.classList.toggle('is-active', j === i));
        tip.show([`${fmt.int(cells[i].value)} ${unit}`, label(cells[i])], anchorOf(cells[i].node, host));
    };
    const clear = () => {
        cells.forEach((cell) => cell.node.classList.remove('is-active'));
        tip.hide();
    };
    const nav = rover(wrap, cells.length, { axis: 'grid', cols, onMove: activate, onLeave: clear });
    cells.forEach((cell, i) => cell.node.addEventListener('pointerenter', () => { nav.set(i); activate(i); }));
    wrap.addEventListener('pointerleave', clear);
}

/** The table-view twin of a chart. rows are arrays of display strings. */
export function dataTable({ caption, columns, rows }) {
    return el('table', { class: 'viz-table' },
        el('caption', { text: caption }),
        el('thead', {}, el('tr', {}, columns.map((col) => el('th', { scope: 'col', class: col.num ? 'num' : null, text: col.label })))),
        el('tbody', {}, rows.map((row) => el('tr', {}, row.map((cell, i) => el(i === 0 ? 'th' : 'td', {
            scope: i === 0 ? 'row' : null,
            class: columns[i].num ? 'num' : null,
            text: cell,
        }))))));
}

/** Calls fn when node's width changes (not on height changes), at most once a frame. */
export function onWidthChange(node, fn) {
    let lastWidth = node.clientWidth;
    let frame = 0;
    new ResizeObserver(() => {
        const width = node.clientWidth;
        if (width === lastWidth || width === 0) return;
        lastWidth = width;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fn);
    }).observe(node);
}
