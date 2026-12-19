// Mappetite game server — one Vercel Function, no dependencies.
// Storage: Upstash Redis over its REST API. Vercel's Upstash integration sets
// KV_REST_API_URL / KV_REST_API_TOKEN; UPSTASH_REDIS_REST_URL / _TOKEN also work.
// Optional: HOST_PASSWORD — if set, creating a game requires it.

import { createHash, randomBytes } from 'node:crypto';

const TTL = 60 * 60 * 24 * 14; // games are kept for 14 days
const MAX_PLAYERS = 80;
const ALPH = 'abcdefghjkmnpqrstuvwxyz23456789';

const rid = n => { let s = ''; for (const b of randomBytes(n)) s += ALPH[b % ALPH.length]; return s; };
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const env = () => ({
  url: (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, ''),
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || ''
});
const K = { g: c => `mp:g:${c}`, h: c => `mp:h:${c}` };

class Fail extends Error { constructor(msg, code = 'bad', status = 400) { super(msg); this.code = code; this.status = status; } }

async function R(cmds) {
  const { url, token } = env();
  const r = await fetch(url + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds.map(c => c.map(String)))
  });
  if (!r.ok) throw new Fail('The game storage is not responding.', 'storage', 502);
  const out = await r.json();
  return out.map(x => { if (x && x.error) throw new Fail('Storage error: ' + x.error, 'storage', 502); return x.result; });
}

/* ---------- input helpers ---------- */
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, max);
const num = (v, lo, hi) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const r4 = n => Math.round(n * 1e4) / 1e4;
const parse = s => { try { return JSON.parse(s); } catch { return null; } };
const codeOk = c => typeof c === 'string' && /^[a-z0-9]{6}$/.test(c);
const idOk = s => typeof s === 'string' && /^[a-z0-9]{6,40}$/.test(s);

/* ---------- scoring (same formulas as the page) ---------- */
function distKm(a, b) {
  const t = Math.PI / 180, dLat = (b.lat - a.lat) * t, dLng = (b.lng - a.lng) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const locPts = d => d <= 25 ? 5000 : Math.round(5000 * Math.exp(-d / 1492.7));
const pricePts = (g, a) => { if (!(g > 0) || !(a > 0)) return 0; const e = Math.abs(Math.log(g / a)); return e <= 0.02 ? 5000 : Math.round(5000 * Math.exp(-2 * e)); };

/* ---------- state ---------- */
async function load(code) {
  if (!codeOk(code)) throw new Fail('That game code is not valid.', 'notfound', 404);
  const [g, h] = await R([['GET', K.g(code)], ['HGETALL', K.h(code)]]);
  const game = g && parse(g);
  if (!game) throw new Fail('Game not found. It may have expired or been deleted.', 'notfound', 404);
  const fields = {};
  if (Array.isArray(h)) for (let i = 0; i < h.length; i += 2) fields[h[i]] = h[i + 1];
  else if (h && typeof h === 'object') Object.assign(fields, h);
  return { game, fields };
}
function playerList(fields) {
  const list = [];
  for (const [f, v] of Object.entries(fields)) {
    if (!f.startsWith('p:')) continue;
    const p = parse(v); if (!p) continue;
    list.push({ pid: f.slice(2), n: p.n, h: p.h ? 1 : 0, at: p.at || 0, t: p.t });
  }
  list.sort((a, b) => a.at - b.at || (a.pid < b.pid ? -1 : 1));
  list.forEach((p, i) => { p.c = i; });
  return list;
}
function roundGuesses(fields, r) {
  const pre = `r${r}:`, out = [];
  for (const [f, v] of Object.entries(fields)) if (f.startsWith(pre)) { const g = parse(v); if (g) out.push({ pid: f.slice(pre.length), ...g }); }
  return out;
}
function view(game, fields, { pid, tok, key } = {}) {
  const players = playerList(fields);
  const host = !!key && sha(key) === game.kh;
  let me = null;
  if (pid && tok) {
    const p = players.find(x => x.pid === pid);
    if (p && p.t === sha(tok)) {
      me = { pid, n: p.n, guesses: {} };
      for (const [f, v] of Object.entries(fields)) {
        const m = f.match(/^r(\d+):(.+)$/);
        if (m && m[2] === pid) { const g = parse(v); if (g) me.guesses['r' + m[1]] = { lat: g.lat, lng: g.lng, price: g.price }; }
      }
    }
  }
  const { ans, kh, ...pub } = game;
  return {
    game: pub,
    players: players.map(({ pid, n, h, c }) => ({ pid, n, h, c })),
    submitted: roundGuesses(fields, game.round).map(g => g.pid),
    me, host
  };
}
const save = (code, game) => R([['SET', K.g(code), JSON.stringify(game), 'EX', TTL], ['EXPIRE', K.h(code), TTL]]);

/* ---------- actions ---------- */
async function create(b) {
  const pw = process.env.HOST_PASSWORD;
  if (pw && b.password !== pw) throw new Fail(b.password ? 'That host password is not right.' : 'This site needs a host password to create games.', 'password', 401);
  const title = clean(b.title, 40) || 'Tasting game';
  const cur = clean(b.cur, 5);
  const items = Array.isArray(b.items) ? b.items.slice(0, 20) : [];
  if (!items.length) throw new Fail('Add at least one sample.');
  const rounds = [], ans = [];
  items.forEach((it, i) => {
    const lat = num(it?.lat, -90, 90), lng = num(it?.lng, -180, 180);
    if (lat == null || lng == null) throw new Fail(`Sample ${i + 1} needs a pin on the map.`);
    const price = it.price === '' || it.price == null ? null : num(it.price, 0.0001, 1e9);
    if (it.price !== '' && it.price != null && price == null) throw new Fail(`Sample ${i + 1} has a price that isn't a positive number.`);
    rounds.push({ hint: clean(it.hint, 40), unit: clean(it.unit, 20), hasPrice: price != null });
    ans.push({ name: clean(it.name, 60) || `Sample ${i + 1}`, place: clean(it.place, 60), lat: r4(lat), lng: r4(lng), price });
  });
  const key = rid(24);
  for (let i = 0; i < 6; i++) {
    const code = rid(6);
    const game = { v: 1, code, title, cur, n: rounds.length, rounds, ans, kh: sha(key), phase: 'lobby', round: 0, reveals: {}, extras: [], createdAt: Date.now() };
    const [ok] = await R([['SET', K.g(code), JSON.stringify(game), 'EX', TTL, 'NX']]);
    if (ok === 'OK') return { code, key };
  }
  throw new Fail('Could not create a game code. Try again.', 'server', 500);
}

async function state(b) {
  const { game, fields } = await load(b.code);
  return view(game, fields, b);
}

async function join(b) {
  const name = clean(b.name, 24);
  if (!name) throw new Fail('Type a name first.');
  const { game, fields } = await load(b.code);
  const players = playerList(fields);
  if (idOk(b.pid) && b.tok) {
    const p = players.find(x => x.pid === b.pid);
    if (p && p.t === sha(b.tok)) {
      const raw = parse(fields['p:' + b.pid]) || {};
      raw.n = name;
      await R([['HSET', K.h(b.code), 'p:' + b.pid, JSON.stringify(raw)]]);
      return { pid: b.pid, tok: b.tok };
    }
  }
  if (players.length >= MAX_PLAYERS) throw new Fail('This game is full.', 'full', 409);
  const pid = 'p' + rid(12), tok = rid(24);
  await R([['HSET', K.h(b.code), 'p:' + pid, JSON.stringify({ n: name, t: sha(tok), at: Date.now() })], ['EXPIRE', K.h(b.code), TTL]]);
  return { pid, tok, title: game.title };
}

async function guess(b) {
  const { game, fields } = await load(b.code);
  const p = idOk(b.pid) && parse(fields['p:' + b.pid]);
  if (!p || p.t !== sha(b.tok)) throw new Fail('Join the game first.', 'nojoin', 403);
  const r = Number(b.round);
  if (game.phase !== 'guess' || game.round !== r) throw new Fail('This round has closed.', 'closed', 409);
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if (lat == null || lng == null) throw new Fail('Place your pin on the map.');
  let price = null;
  if (game.rounds[r].hasPrice) { price = num(b.price, 0.0001, 1e9); if (price == null) throw new Fail('Enter a price guess.'); price = Math.round(price * 100) / 100; }
  await R([['HSETNX', K.h(b.code), `r${r}:${b.pid}`, JSON.stringify({ lat: r4(lat), lng: r4(lng), price, at: Date.now() })]]);
  return { ok: true };
}

function reveal(game, fields) {
  const r = game.round, a = game.ans[r], rd = game.rounds[r];
  const pmap = Object.fromEntries(playerList(fields).map(p => [p.pid, p]));
  const res = roundGuesses(fields, r).map(g => {
    const pl = pmap[g.pid], km = distKm(g, a), lp = locPts(km);
    const pp = rd.hasPrice ? pricePts(+g.price, +a.price) : null;
    return { pid: g.pid, n: pl?.n || 'Player', c: pl?.c ?? 0, lat: g.lat, lng: g.lng, price: g.price ?? null, km: Math.round(km * 10) / 10, lp, pp, t: lp + (pp || 0) };
  }).sort((x, y) => y.t - x.t);
  game.reveals['r' + r] = { a: { name: a.name, place: a.place, lat: a.lat, lng: a.lng, price: a.price }, res };
}

async function host(b) {
  let { game, fields } = await load(b.code);
  if (!b.key || sha(b.key) !== game.kh) throw new Fail('Only the host can do that.', 'forbidden', 403);
  const code = b.code, r = Number(b.round);
  let changed = false, reread = false;
  switch (b.op) {
    case 'start':
      if (game.phase === 'lobby') { game.phase = 'guess'; game.round = 0; changed = true; }
      break;
    case 'reveal':
      if (game.phase === 'guess' && game.round === r) { reveal(game, fields); game.phase = 'reveal'; changed = true; }
      break;
    case 'next':
      if (game.phase === 'reveal' && game.round === r) {
        if (game.round >= game.n - 1) game.phase = 'final'; else { game.round += 1; game.phase = 'guess'; }
        changed = true;
      }
      break;
    case 'restart': {
      const del = Object.keys(fields).filter(f => /^r\d+:/.test(f));
      if (del.length) await R([['HDEL', K.h(code), ...del]]);
      Object.assign(game, { phase: 'lobby', round: 0, reveals: {}, extras: [] });
      changed = reread = true;
      break;
    }
    case 'seat': {
      if (game.phase !== 'guess' || game.round !== r) throw new Fail('This round has closed.', 'closed', 409);
      const name = clean(b.name, 24); if (!name) throw new Fail("Add the player's name.");
      const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
      if (lat == null || lng == null) throw new Fail('Place the pin on the map.');
      let price = null;
      if (game.rounds[r].hasPrice) { price = num(b.price, 0.0001, 1e9); if (price == null) throw new Fail('Enter a price guess.'); }
      const players = playerList(fields);
      let p = players.find(x => x.n.toLowerCase() === name.toLowerCase());
      const cmds = [];
      if (!p) {
        if (players.length >= MAX_PLAYERS) throw new Fail('This game is full.', 'full', 409);
        p = { pid: 'h' + rid(12) };
        cmds.push(['HSET', K.h(code), 'p:' + p.pid, JSON.stringify({ n: name, h: 1, t: '', at: Date.now() })]);
      }
      cmds.push(['HSET', K.h(code), `r${r}:${p.pid}`, JSON.stringify({ lat: r4(lat), lng: r4(lng), price, at: Date.now() })]);
      await R(cmds);
      reread = true;
      break;
    }
    case 'extra': {
      const name = clean(b.name, 24), t = num(b.t, 0, 1e7);
      if (!name || t == null) throw new Fail('Add a name and a points total.');
      if ((game.extras || []).length >= 50) throw new Fail('Too many added scores.');
      (game.extras ||= []).push({ n: name, t: Math.round(t) });
      changed = true;
      break;
    }
    case 'delete':
      await R([['DEL', K.g(code), K.h(code)]]);
      return { deleted: true };
    default:
      throw new Fail('Unknown host action.');
  }
  if (changed) { game.v = (game.v || 0) + 1; game.at = Date.now(); await save(code, game); }
  if (reread) ({ fields } = await load(code));
  return view(game, fields, { key: b.key });
}

async function ping() {
  const [pong] = await R([['PING']]);
  return { ok: true, storage: pong === 'PONG' ? 'ok' : 'error', password: !!process.env.HOST_PASSWORD };
}

const ACTIONS = { create, state, join, guess, host, ping };

/* ---------- HTTP ---------- */
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad', message: 'Invalid request.' }, 400); }
  const { url, token } = env();
  if (!url || !token) {
    if (body?.action === 'ping') return json({ ok: false, storage: 'missing' });
    return json({ error: 'storage', message: 'Game storage is not connected yet. Add an Upstash Redis database to this Vercel project, then redeploy.' }, 503);
  }
  const fn = ACTIONS[body?.action];
  if (!fn) return json({ error: 'bad', message: 'Unknown action.' }, 400);
  try {
    return json(await fn(body));
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ error: 'server', message: 'Something went wrong on the server.' }, 500);
  }
}

export function GET() {
  return json({ ok: true, app: 'mappetite' });
}
