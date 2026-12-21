/* AS202902 live BGP links + RIS update activity. Data: /api/bgp.json (public feed, refreshed every ~2 min). */
(() => {
    'use strict';
    const FEED = '/api/bgp.json';
    const POLL = 60000;
    const STALE = 10 * 60 * 1000;
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmtRate = (b) => {
        if (b == null) return '-';
        if (b >= 1e9) return (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + ' Gbit/s';
        if (b >= 1e6) return (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' Mbit/s';
        if (b >= 1e3) return (b / 1e3).toFixed(b >= 1e4 ? 0 : 1) + ' kbit/s';
        return Math.round(b) + ' bit/s';
    };
    const short = (b) => fmtRate(b).replace(' bit/s', '').replace(' kbit/s', 'k').replace(' Mbit/s', 'M').replace(' Gbit/s', 'G');
    const ago = (iso) => {
        const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
        if (s < 90) return 'just now';
        if (s < 3600) return Math.round(s / 60) + ' min ago';
        return Math.round(s / 3600) + ' h ago';
    };
    const ROLE = { primary: 'Primary', backup: 'Backup', ibgp: 'iBGP', transit: 'Transit' };
    let feed = null;

    // ------------------------------------------------------------ tooltip
    const tip = $('bgp-tip');
    function showTip(html, ev) {
        tip.innerHTML = html;
        tip.hidden = false;
        const r = tip.getBoundingClientRect();
        let x = ev.clientX + 14, y = ev.clientY + 14;
        if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - 14;
        if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - 14;
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
    }
    const hideTip = () => { tip.hidden = true; };

    // ------------------------------------------------------------ sessions
    const linkState = (l) => (l.status === 'up' ? 'up' : 'down');
    const STATE_TXT = { up: 'Up', down: 'Down' };
    const STATE_ICON = { up: '✓', down: '✗' };
    const sessCell = (l) => `<span class="sess st-${linkState(l)}"><b>${STATE_ICON[linkState(l)]}</b> ${STATE_TXT[linkState(l)]}</span>`;
    const days = (s) => Math.round(s / 86400 * 10) / 10;
    function uptimeCell(l) {
        if (l.uptime7d == null) return '<span class="muted">collecting</span>';
        const full = (l.observed || 0) >= (feed.uptime_window || 604800) * 0.99;
        const txt = l.uptime7d.toFixed(2) + '%';
        return full ? txt : `<span title="${esc('Based on ' + days(l.observed) + ' days of data so far')}">${txt}*</span>`;
    }

    // ------------------------------------------------------------ map
    const node = (id) => feed.nodes.find((n) => n.id === id) || { id, label: id };
    const upDown = (l) => ({ up: l.up, down: l.down });
    function layout(w, h, narrow) {
        const col = { site: [], border: [], upstream: [] };
        feed.nodes.forEach((n) => (col[n.role] || col.upstream).push(n));
        const ri = (n) => {
            const l = feed.links.find((x) => x.b === n.id || x.a === n.id);
            const r = l && (l.a === n.id ? l.b : l.a);
            return col.border.findIndex((z) => z.id === r);
        };
        col.upstream.sort((a, b) => ri(a) - ri(b));
        const pos = {};
        if (narrow) {
            const row = (list, y) => list.forEach((n, i) => { pos[n.id] = { x: w * (i + 0.5) / list.length, y }; });
            row(col.upstream, h * 0.1);
            row(col.border, h * 0.5);
            row(col.site, h * 0.9);
        } else {
            const place = (list, x) => list.forEach((n, i) => { pos[n.id] = { x, y: h * (i + 0.5) / list.length }; });
            place(col.site, w * 0.12);
            place(col.border, w * 0.5);
            place(col.upstream, w * 0.88);
        }
        return { pos, col };
    }
    const width = (b) => (b ? Math.min(9, 1.6 + Math.log10(1 + b / 1000) * 1.5) : 1.2);
    const speed = (b) => (b ? Math.max(0.4, 3.2 - Math.log10(1 + b / 1000) * 0.55) : 0);

    function drawMap() {
        const el = $('bgp-map');
        if (!feed || !el) return;
        const w = Math.max(280, el.clientWidth);
        const narrow = w < 640;
        const h = narrow ? 420 : 400;
        const { pos, col } = layout(w, h, narrow);
        const perRow = Math.max(col.site.length, col.border.length, col.upstream.length, 1);
        const nw = narrow ? Math.min(96, w / perRow - 6) : Math.min(150, w * 0.17);
        const nh = narrow ? 40 : 46;
        const placed = [];
        const edges = feed.links.map((l) => {
            const p = pos[l.a], q = pos[l.b];
            if (!p || !q) return '';
            const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1, ox = -dy / len * 3.2, oy = dx / len * 3.2;
            const { up, down } = upDown(l);
            const lane = (d, v, sx, sy, ex, ey) => `<line class="lane ${d}${v ? ' moving' : ''}" x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke-width="${width(v).toFixed(1)}"${v ? ` style="animation-duration:${speed(v).toFixed(2)}s"` : ''}/>`;
            const txt = `↑${short(up)} ↓${short(down)}`;
            const lw = txt.length * 6.4 + 12;
            let mx = p.x + dx * 0.5, my = p.y + dy * 0.5;
            for (const t of [0.5, 0.36, 0.64, 0.26, 0.74, 0.44, 0.56]) {
                const cx = p.x + dx * t, cy = p.y + dy * t;
                if (!placed.some((b) => Math.abs(b.x - cx) < (b.w + lw) / 2 + 4 && Math.abs(b.y - cy) < 21)) { mx = cx; my = cy; break; }
            }
            placed.push({ x: mx, y: my, w: lw });
            return `<g class="edge st-${linkState(l)}" data-link="${esc(l.id)}" tabindex="0" aria-label="${esc(l.label + ', ' + STATE_TXT[linkState(l)] + ', north ' + fmtRate(up) + ', south ' + fmtRate(down))}">
                <line class="hit" x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}"/>
                ${lane('up', up, p.x + ox, p.y + oy, q.x + ox, q.y + oy)}${lane('down', down, q.x - ox, q.y - oy, p.x - ox, p.y - oy)}
                ${narrow ? '' : `<g class="lbl" transform="translate(${mx.toFixed(1)},${my.toFixed(1)})"><rect x="${-lw / 2}" y="-9" width="${lw}" height="18" rx="9"/><text text-anchor="middle" y="4">${esc(txt)}</text></g>`}</g>`;
        }).join('');
        const nodes = feed.nodes.map((n) => {
            const p = pos[n.id];
            if (!p) return '';
            const big = n.role === 'border' && !narrow, ww = big ? nw * 1.1 : nw, hh = big ? nh * 1.2 : nh;
            const sub = [n.asn ? 'AS' + n.asn : '', narrow ? '' : n.place || ''].filter(Boolean).join(' · ');
            return `<g class="node role-${esc(n.role || 'upstream')}" transform="translate(${(p.x - ww / 2).toFixed(1)},${(p.y - hh / 2).toFixed(1)})">
                <rect width="${ww}" height="${hh}" rx="8"/><text x="${ww / 2}" y="${hh / 2 - (sub ? 2 : -4)}" text-anchor="middle" class="name">${esc(n.label)}</text>
                ${sub ? `<text x="${ww / 2}" y="${hh / 2 + 12}" text-anchor="middle" class="sub">${esc(sub)}</text>` : ''}</g>`;
        }).join('');
        el.innerHTML = `<svg class="${narrow ? 'narrow' : ''}" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${edges}${nodes}</svg>`;
        // Shrink node text that overflows its box
        el.querySelectorAll('.node').forEach((g) => {
            const max = g.querySelector('rect').width.baseVal.value - 8;
            g.querySelectorAll('text').forEach((t) => {
                const tw = t.getComputedTextLength();
                if (tw > max) t.style.fontSize = (parseFloat(getComputedStyle(t).fontSize) * max / tw).toFixed(1) + 'px';
            });
        });
        el.querySelectorAll('[data-link]').forEach((g) => {
            const l = feed.links.find((x) => x.id === g.dataset.link);
            const html = () => `<b>${esc(l.label)}</b> <span class="muted">${esc(ROLE[l.role] || '')}</span>`
                + `<div class="tip-grid"><span>${sessCell(l)}</span><span>${uptimeCell(l)} uptime (7 d)</span><span>↑ ${esc(fmtRate(l.up))}</span><span>↓ ${esc(fmtRate(l.down))}</span></div>`;
            g.addEventListener('mousemove', (ev) => { hl(l.id, true); showTip(html(), ev); });
            g.addEventListener('mouseleave', () => { hl(l.id, false); hideTip(); });
            g.addEventListener('focus', () => hl(l.id, true));
            g.addEventListener('blur', () => hl(l.id, false));
        });
    }
    function hl(id, on) {
        document.querySelectorAll(`[data-link="${CSS.escape(id)}"]`).forEach((x) => x.classList.toggle('hl', on));
    }

    // ------------------------------------------------------------ table
    function drawTable() {
        $('bgp-rows').innerHTML = feed.links.map((l) => `<tr data-link="${esc(l.id)}">
            <td><b>${esc(l.label)}</b><div class="muted">${esc(node(l.a).asn ? 'AS' + node(l.a).asn : '')} ⇄ ${esc(node(l.b).asn ? 'AS' + node(l.b).asn : '')}<span class="type-inline"> · ${esc(ROLE[l.role] || '')}</span></div></td>
            <td class="col-type">${esc(ROLE[l.role] || l.role || '')}</td>
            <td class="col-sess">${sessCell(l)}</td>
            <td class="num col-upt" data-l="Uptime">${uptimeCell(l)}</td>
            <td class="num" data-l="↑ North">${esc(fmtRate(l.up))}</td>
            <td class="num" data-l="↓ South">${esc(fmtRate(l.down))}</td></tr>`).join('');
        document.querySelectorAll('#bgp-rows tr').forEach((tr) => {
            tr.addEventListener('mouseenter', () => hl(tr.dataset.link, true));
            tr.addEventListener('mouseleave', () => hl(tr.dataset.link, false));
        });
    }
    const fmtBytes = (b) => {
        if (b == null) return '-';
        const u = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
        let i = 0;
        while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
        return (i ? b.toFixed(b >= 10 ? 0 : 1) : Math.round(b)) + ' ' + u[i];
    };
    const RANGES = [['24h', '24 h', 1], ['30d', '30 d', 30], ['90d', '90 d', 90], ['180d', '180 d', 180]];
    let range = (() => { try { return localStorage.getItem('bgp-range') || '24h'; } catch (e) { return '24h'; } })();
    function drawTotals() {
        const t = feed.transit_totals;
        $('bgp-totals-sec').hidden = !t;
        if (!t) return;
        const r = RANGES.find((x) => x[0] === range) || RANGES[0];
        const v = t[r[0]] || {};
        const partial = t.since && r[2] > 1 && (Date.now() - Date.parse(t.since + 'T00:00:00Z')) < (r[2] - 1) * 86400000;
        document.querySelectorAll('#bgp-range [data-range]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === r[0])));
        $('bgp-totals').innerHTML = `<span><b>↑ ${esc(fmtBytes(v.up))}</b> Up</span><span><b>↓ ${esc(fmtBytes(v.down))}</b> Down</span>`;
        $('bgp-totals-note').textContent = partial ? `Data since ${t.since}` : '';
    }
    document.querySelectorAll('#bgp-range [data-range]').forEach((b) => b.addEventListener('click', () => {
        range = b.dataset.range;
        try { localStorage.setItem('bgp-range', range); } catch (e) { /* private mode */ }
        if (feed) drawTotals();
    }));
    // aggregate over all transit links: upstream = toward the upstreams (north), downstream = from them (south)
    function drawTransit() {
        const tl = feed.links.filter((l) => l.role === 'transit');
        const sum = (k) => (tl.some((l) => l[k] != null) ? tl.reduce((s, l) => s + (l[k] || 0), 0) : null);
        $('bgp-transit').title = `Total transit traffic over all ${tl.length} upstreams: Up = to the upstreams, Down = from them`;
        $('bgp-transit').innerHTML = `<span><b>↑ ${esc(fmtRate(sum('up')))}</b> Up</span><span><b>↓ ${esc(fmtRate(sum('down')))}</b> Down</span>`;
    }
    function drawStatus() {
        drawTransit();
        drawTotals();
        const up = feed.links.filter((l) => l.status === 'up').length;
        const down = feed.links.length - up;
        const stale = Date.now() - Date.parse(feed.generated) > STALE;
        const cls = stale ? 'warn' : down ? 'bad' : 'good';
        $('bgp-status').className = 'bgp-status ' + cls;
        $('bgp-status').innerHTML = `<div class="bgp-tile-v"><span><b>${up} of ${feed.links.length}</b> up</span>${down ? `<span class="bad"><b>${down}</b> down</span>` : ''}</div>`
            + `<span class="bgp-tile-sub">Updated <span id="bgp-ago">${esc(ago(feed.measured || feed.generated))}</span>${stale ? ' · <b>live data delayed</b>' : ''} · <span id="bgp-countdown"></span></span>`;
        tick();
    }

    // ------------------------------------------------------------ RIS chart
    let scale = 'linear';
    function drawRis() {
        const r = feed && feed.ris;
        const el = $('ris-chart');
        if (!r || !r.bins || !r.bins.length) { el.innerHTML = '<p class="muted">RIS data not available.</p>'; return; }
        const bins = r.bins.map(([t, a, wd]) => ({ t: Date.parse(t), a, w: wd }));
        const W = Math.max(300, el.clientWidth), H = 240, L = 44, R = 8, T = 10, B = 26;
        const pw = W - L - R, ph = H - T - B;
        const t0 = bins[0].t, t1 = bins[bins.length - 1].t + r.period * 1000;
        const x = (t) => L + (t - t0) / (t1 - t0) * pw;
        const max = Math.max(1, ...bins.map((b) => b.a + b.w));
        const yv = scale === 'log' ? (v) => (v <= 0 ? 0 : Math.log10(1 + v) / Math.log10(1 + max)) : (v) => v / max;
        const y = (v) => T + ph - yv(v) * ph;
        const bw = Math.max(1, pw / bins.length - 1);
        // grid + y labels
        const ticks = scale === 'log'
            ? [1, 10, 100, 1000, 10000, 100000].filter((v) => v <= max)
            : [0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
        let g = ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="axis" x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v.toLocaleString()}</text>`).join('');
        g += `<line class="base" x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}"/>`;
        // day ticks (UTC midnight)
        const d0 = new Date(t0); d0.setUTCHours(24, 0, 0, 0);
        for (let d = d0.getTime(); d < t1; d += 86400000) {
            const dt = new Date(d);
            g += `<line class="grid day" x1="${x(d).toFixed(1)}" x2="${x(d).toFixed(1)}" y1="${T}" y2="${T + ph}"/><text class="axis" x="${(x(d) + 3).toFixed(1)}" y="${H - 8}">${W < 520 ? dt.getUTCDate() : dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</text>`;
        }
        // bars: announcements at the base, withdrawals stacked with a 1px gap
        const bars = bins.map((b, i) => {
            const bx = x(b.t).toFixed(1);
            const ya = y(b.a), yw = y(b.a + b.w);
            const aH = T + ph - ya, wH = ya - yw - (b.a && b.w ? 1 : 0);
            return `<g class="bar" data-i="${i}"><rect class="hit" x="${bx}" y="${T}" width="${(bw + 1).toFixed(1)}" height="${ph}"/>`
                + (b.a ? `<rect class="ann" x="${bx}" y="${ya.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, aH).toFixed(1)}"/>` : '')
                + (b.w ? `<rect class="wd" x="${bx}" y="${yw.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, wH).toFixed(1)}"/>` : '') + '</g>';
        }).join('');
        el.innerHTML = `<svg width="100%" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hourly RIS announcements and withdrawals, last 7 days">${g}${bars}</svg>`;
        el.querySelectorAll('.bar').forEach((gb) => {
            const b = bins[+gb.dataset.i];
            gb.addEventListener('mousemove', (ev) => {
                gb.classList.add('on');
                const when = new Date(b.t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
                showTip(`<b>${esc(when)} UTC</b><br><i class="sw ris-ann"></i> ${b.a.toLocaleString()} announcements<br><i class="sw ris-wd"></i> ${b.w.toLocaleString()} withdrawals`, ev);
            });
            gb.addEventListener('mouseleave', () => { gb.classList.remove('on'); hideTip(); });
        });
        // stats + daily table
        const sumA = bins.reduce((s, b) => s + b.a, 0), sumW = bins.reduce((s, b) => s + b.w, 0);
        const vis = r.peers_total ? `${r.peers_seeing} of ${r.peers_total} RIS peers (${(100 * r.peers_seeing / r.peers_total).toFixed(1)}%)` : '-';
        $('ris-stats').innerHTML = `<div class="info-label">Visibility:</div><div class="info-value">${esc(vis)}</div>
            <div class="info-label">Announced (7 d):</div><div class="info-value">${sumA.toLocaleString()}</div>
            <div class="info-label">Withdrawn (7 d):</div><div class="info-value">${sumW.toLocaleString()}</div>
            <div class="info-label">Source:</div><div class="info-value"><a href="https://stat.ripe.net/resource/2a0f:85c1:e16::/48" target="_blank">RIPEstat</a>, fetched ${esc(ago(r.fetched))}</div>`;
        const days = new Map();
        bins.forEach((b) => {
            const k = new Date(b.t).toISOString().slice(0, 10);
            const d = days.get(k) || { a: 0, w: 0 };
            d.a += b.a; d.w += b.w;
            days.set(k, d);
        });
        $('ris-rows').innerHTML = [...days].map(([k, d]) => `<tr><td>${k}</td><td class="num">${d.a.toLocaleString()}</td><td class="num">${d.w.toLocaleString()}</td></tr>`).join('');
    }
    document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
        scale = b.dataset.scale;
        document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        drawRis();
    }));

    // ------------------------------------------------------------ load
    async function load() {
        try {
            const r = await fetch(FEED, { cache: 'no-store' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const d = await r.json();
            if (d.v !== 1 || !Array.isArray(d.links)) throw new Error('unexpected data');
            feed = d;
            $('bgp-error').style.display = 'none';
            drawStatus();
            drawMap();
            drawTable();
            drawRis();
        } catch (e) {
            $('bgp-status').textContent = '';
            $('bgp-error').innerHTML = `<strong>Live BGP data is unavailable right now.</strong><br>${esc(e.message)}<br>Check the <a href="https://status.antaresnetwork.com">Status Page</a> or <a href="https://bgp.tools/as/202902" target="_blank">bgp.tools</a>.`;
            $('bgp-error').style.display = 'block';
        }
    }
    // refresh countdown: next fetch of the feed, shown in the status line
    let nextAt = 0, loading = false;
    function tick() {
        const left = nextAt ? Math.ceil((nextAt - Date.now()) / 1000) : null;
        if (left !== null && left <= 0 && !loading && !document.hidden) {
            loading = true;
            load().finally(() => { loading = false; nextAt = Date.now() + POLL; tick(); });
        }
        const cd = $('bgp-countdown');
        if (cd) cd.textContent = loading || left === null ? 'refreshing…' : left <= 0 ? 'refresh paused (tab hidden)' : `refreshing in ${left} s`;
        const ag = $('bgp-ago');
        if (ag && feed) ag.textContent = ago(feed.measured || feed.generated);
    }
    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { drawMap(); drawRis(); }, 150); });
    window.addEventListener('DOMContentLoaded', () => {
        load().finally(() => { nextAt = Date.now() + POLL; tick(); });
        setInterval(tick, 1000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden && nextAt && Date.now() >= nextAt) tick(); });
    });
})();
