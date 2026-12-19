// Local server: serves public/ and api/game.js like Vercel does.
// Run:  node dev-server.js     (Node 18 or newer)
// Without Redis settings it keeps games in memory, so you can also play on a
// laptop over local Wi-Fi with no internet: players open the network address
// printed below. Games are lost when the server stops.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const memory = !(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL);
if (memory) { process.env.KV_REST_API_URL = `http://127.0.0.1:${PORT}/__redis`; process.env.KV_REST_API_TOKEN = 'local'; }
const api = await import('./api/game.js');

/* tiny in-memory stand-in for the Redis commands the game uses */
const db = new Map();
const live = k => { const e = db.get(k); if (e && e.exp && e.exp < Date.now()) { db.delete(k); return null; } return e || null; };
function run([op, ...a]) {
  const k = a[0];
  switch (String(op).toUpperCase()) {
    case 'PING': return 'PONG';
    case 'GET': return live(k)?.v ?? null;
    case 'SET': {
      const nx = a.includes('NX'), i = a.indexOf('EX');
      if (nx && live(k)) return null;
      db.set(k, { v: a[1], exp: i > 0 ? Date.now() + Number(a[i + 1]) * 1000 : 0 }); return 'OK';
    }
    case 'DEL': return a.reduce((n, x) => n + (db.delete(x) ? 1 : 0), 0);
    case 'EXPIRE': { const e = live(k); if (!e) return 0; e.exp = Date.now() + Number(a[1]) * 1000; return 1; }
    case 'HSET': case 'HSETNX': {
      let e = live(k); if (!e) { e = { v: new Map(), exp: 0 }; db.set(k, e); }
      if (String(op).toUpperCase() === 'HSETNX' && e.v.has(a[1])) return 0;
      for (let i = 1; i < a.length; i += 2) e.v.set(a[i], a[i + 1]); return 1;
    }
    case 'HGET': return live(k)?.v.get(a[1]) ?? null;
    case 'HGETALL': { const e = live(k); return e ? [...e.v].flat() : []; }
    case 'HDEL': { const e = live(k); if (!e) return 0; return a.slice(1).reduce((n, f) => n + (e.v.delete(f) ? 1 : 0), 0); }
    default: return { error: 'unsupported ' + op };
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const body = req => new Promise((ok, no) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/__redis/pipeline' && memory) {
      const cmds = JSON.parse((await body(req)).toString() || '[]');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(cmds.map(c => { const r = run(c); return r && r.error ? r : { result: r }; })));
    }
    if (url.pathname === '/api/game') {
      const raw = req.method === 'POST' ? await body(req) : undefined;
      const r = await (req.method === 'POST' ? api.POST : api.GET)(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body: raw }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(PUB, p);
    if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (e.code === 'ENOENT') { res.writeHead(404); return res.end('Not found'); }
    console.error(e); res.writeHead(500); res.end('Server error');
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log(`\nMappetite running ${memory ? '(games kept in memory)' : '(using your Redis database)'}`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const list of Object.values(networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) console.log(`  Same Wi-Fi:     http://${n.address}:${PORT}   <- open the host screen with this one`);
  console.log('');
});
