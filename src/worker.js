// as202902.net Worker: static assets + the public BGP feed.
// GET  /api/bgp.json  -> latest feed from KV (public, short edge cache)
// PUT  /api/bgp.json  -> publisher upload, Ed25519 signed (public key in var FEED_PUBKEY, hex), validated, stored in KV
const KEY = 'bgp.json';
const MAX_BYTES = 64 * 1024;
const MAX_SKEW = 300;

const json = (body, status = 200, extra = {}) => new Response(body, {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...extra },
});

const hex = (h) => new Uint8Array((h.match(/../g) || []).map((b) => parseInt(b, 16)));

async function verify(pubHex, sigHex, msg) {
  if (!/^[0-9a-f]{64}$/.test(pubHex) || !/^[0-9a-f]{128}$/.test(sigHex)) return false;
  const key = await crypto.subtle.importKey('raw', hex(pubHex), { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'Ed25519' }, key, hex(sigHex), new TextEncoder().encode(msg));
}

// shape check: only the fields the page uses, nothing else is stored
function valid(d) {
  const str = (s) => typeof s === 'string' && s.length <= 64;
  const num = (n) => n === null || (typeof n === 'number' && Number.isFinite(n));
  return d && d.v === 1 && Array.isArray(d.nodes) && Array.isArray(d.links) && d.nodes.length <= 32 && d.links.length <= 64
    && d.nodes.every((n) => str(n.id) && str(n.label) && ['site', 'border', 'upstream'].includes(n.role))
    && d.links.every((l) => str(l.id) && str(l.a) && str(l.b) && str(l.label) && num(l.up) && num(l.down)
      && ['up', 'static', 'down'].includes(l.status) && num(l.uptime7d ?? null) && num(l.observed ?? null))
    && totalsOk(d.transit_totals) && tier1Ok(d.tier1);
}

// optional transit byte totals: {24h|30d|90d|180d: {up, down}, since: 'YYYY-MM-DD' | null}
function totalsOk(t) {
  if (t === undefined || t === null) return true;
  const num = (n) => n === null || (typeof n === 'number' && Number.isFinite(n) && n >= 0);
  const keys = ['24h', '30d', '90d', '180d', 'since'];
  return typeof t === 'object' && Object.keys(t).every((k) => keys.includes(k))
    && keys.slice(0, 4).every((k) => t[k] === undefined || (t[k] && num(t[k].up) && num(t[k].down) && Object.keys(t[k]).length === 2))
    && (t.since === undefined || t.since === null || /^\d{4}-\d{2}-\d{2}$/.test(t.since));
}

// optional tier 1 paths: {peers, fetched, names: {asn: name}, nets: [{asn, peers, paths: [{p: [asn...], n}]}]}
function tier1Ok(t) {
  if (t === undefined || t === null) return true;
  const int = (n) => Number.isInteger(n) && n >= 0 && n <= 4294967295;
  return typeof t === 'object' && Object.keys(t).every((k) => ['peers', 'fetched', 'names', 'nets'].includes(k)) && int(t.peers)
    && typeof t.fetched === 'string' && t.fetched.length <= 32
    && t.names && typeof t.names === 'object' && Object.keys(t.names).length <= 256
    && Object.entries(t.names).every(([k, v]) => /^\d{1,10}$/.test(k) && typeof v === 'string' && v.length <= 64)
    && Array.isArray(t.nets) && t.nets.length <= 32
    && t.nets.every((n) => n && int(n.asn) && int(n.peers) && Array.isArray(n.paths) && n.paths.length <= 8
      && n.paths.every((x) => x && int(x.n) && Array.isArray(x.p) && x.p.length >= 2 && x.p.length <= 32 && x.p.every(int)));
}

async function ingest(request, env) {
  if (!env.FEED_PUBKEY) return json('{"error":"not configured"}', 503);
  const ts = request.headers.get('x-feed-timestamp') || '';
  const sig = (request.headers.get('x-feed-signature') || '').toLowerCase();
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW) return json('{"error":"bad timestamp"}', 401);
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BYTES) return json('{"error":"too large"}', 413);
  const body = await request.text();
  if (body.length > MAX_BYTES) return json('{"error":"too large"}', 413);
  if (!(await verify(String(env.FEED_PUBKEY).toLowerCase(), sig, `${ts}.${body}`))) return json('{"error":"bad signature"}', 401);
  let d;
  try { d = JSON.parse(body); } catch { return json('{"error":"bad json"}', 400); }
  if (!valid(d)) return json('{"error":"bad shape"}', 422);
  await env.BGP_FEED.put(KEY, JSON.stringify(d));
  return json('{"ok":true}');
}

// dev env: no uploads, and every response carries noindex
function noindex(resp, env) {
  if (env.NOINDEX !== '1') return resp;
  const r = new Response(resp.body, resp);
  r.headers.set('x-robots-tag', 'noindex, nofollow');
  return r;
}

export default {
  async fetch(request, env) {
    return noindex(await route(request, env), env);
  },
};

async function route(request, env) {
  {
    const url = new URL(request.url);
    if (url.pathname === '/api/bgp.json') {
      if (request.method === 'PUT') return env.READ_ONLY === '1' ? json('{"error":"read-only"}', 403) : ingest(request, env);
      if (request.method !== 'GET' && request.method !== 'HEAD') return json('{"error":"method"}', 405, { allow: 'GET, HEAD, PUT' });
      const v = await env.BGP_FEED.get(KEY, { cacheTtl: 60 });
      if (!v) return json('{"error":"no data yet"}', 503, { 'cache-control': 'no-store' });
      return json(v, 200, { 'cache-control': 'public, max-age=60' });
    }
    return env.ASSETS.fetch(request);
  }
}
