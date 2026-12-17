#!/usr/bin/env node
/**
 * Dev-сервер без залежностей: статика + SPA-фолбек + живе оновлення (SSE)
 * і API адмінки (admin.html) для запису base.json, components.json, exports/ і media/.
 *   node serve.js            → http://localhost:4321   (адмінка: /admin.html)
 *   PORT=8080 node serve.js
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4321;
const HOST = process.env.HOST || 'localhost';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.astro': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/* ---------- API адмінки ---------- */
const ADMIN_API = '/__admin/';
const SAVE_FILES = new Set(['base.json', 'components.json']);
const EXPORTS = path.join(ROOT, 'exports');
const MEDIA = path.join(ROOT, 'media');
const EXPORT_EXT = new Set(['.css', '.html', '.json', '.js', '.txt', '.md', '.svg', '.xml', '.webmanifest',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ico', '.woff', '.woff2']); // картинки — копія media/ для сайту
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg']);
const EXPORT_NAMES = new Set(['_redirects']); // файли без розширення, які можна писати в exports/
const KEEP_IN_EXPORTS = new Set(['README.md', '.gitkeep']);
const MAX_BODY = 64 * 1024 * 1024;

function safeJoin(base, rel, exts) {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..' || p.startsWith('.'))) throw new Error('недопустимий шлях');
  const target = path.join(base, ...parts);
  if (!target.startsWith(base + path.sep)) throw new Error('недопустимий шлях');
  if (!exts.has(path.extname(target).toLowerCase()) && !(base === EXPORTS && EXPORT_NAMES.has(path.basename(target)))) throw new Error(`тип файлу ${path.extname(target) || '(без розширення)'} не дозволено`);
  return target;
}

function dataMtimes() {
  const out = {};
  for (const n of SAVE_FILES) { try { out[n] = Math.round(fs.statSync(path.join(ROOT, n)).mtimeMs); } catch {} }
  return out;
}
function listExports() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      if (e.name.startsWith('.') || KEEP_IN_EXPORTS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else {
        const st = fs.statSync(abs);
        out.push({ path: path.relative(EXPORTS, abs).split(path.sep).join('/'), size: st.size, mtime: Math.round(st.mtimeMs) });
      }
    }
  };
  walk(EXPORTS);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Писати на диск можна лише з цього ж комп'ютера і з цього ж сайту (без CSRF). */
function mayWrite(req) {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const local = ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
  const origin = req.headers.origin;
  let same = true;
  if (origin) {
    try { same = new URL(origin).host === req.headers.host; } catch { same = false; }
  }
  return (local || process.env.ADMIN_WRITE === '1') && same;
}

const json = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(data));
};

function adminApi(req, res, url) {
  const route = decodeURIComponent(url.pathname).slice(ADMIN_API.length);
  if (req.method === 'GET' && route === 'status') return json(res, 200, { ok: true, server: 'serve.js', write: mayWrite(req), exports: listExports(), files: dataMtimes() });
  if (!mayWrite(req)) return json(res, 403, { error: 'запис дозволено лише з localhost' });

  if (req.method === 'DELETE' && route.replace(/\/$/, '') === 'export') {
    let removed = 0;
    for (const name of fs.existsSync(EXPORTS) ? fs.readdirSync(EXPORTS) : []) {
      if (KEEP_IN_EXPORTS.has(name)) continue;
      fs.rmSync(path.join(EXPORTS, name), { recursive: true, force: true });
      removed++;
    }
    return json(res, 200, { ok: true, removed });
  }
  if (req.method === 'DELETE' && route.startsWith('media/')) {
    let target;
    try { target = safeJoin(MEDIA, route.slice(6), MEDIA_EXT); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return json(res, 404, { error: 'файлу немає в media/' });
    fs.unlinkSync(target);
    const rel = path.relative(ROOT, target).split(path.sep).join('/');
    console.log(`  ✗ ${rel}`);
    return json(res, 200, { ok: true, path: rel });
  }
  if (req.method !== 'PUT') return json(res, 405, { error: 'метод не підтримується' });

  const slash = route.indexOf('/');
  const kind = slash < 0 ? route : route.slice(0, slash);
  const rel = slash < 0 ? '' : route.slice(slash + 1);
  let target;
  try {
    if (kind === 'save' && SAVE_FILES.has(rel)) target = path.join(ROOT, rel);
    else if (kind === 'export') target = safeJoin(EXPORTS, rel, EXPORT_EXT);
    else if (kind === 'media') target = safeJoin(MEDIA, rel, MEDIA_EXT);
    else return json(res, 404, { error: 'невідомий запит' });
  } catch (e) {
    return json(res, 400, { error: e.message });
  }

  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { json(res, 413, { error: 'файл завеликий' }); req.destroy(); }
    else chunks.push(c);
  });
  req.on('end', () => {
    if (size > MAX_BODY) return;
    const body = Buffer.concat(chunks);
    if (kind === 'save') {
      try { JSON.parse(body.toString('utf8')); } catch { return json(res, 400, { error: 'це не JSON' }); }
    }
    if (kind === 'media') { // не перезаписуємо медіа: m.png → m-2.png
      const ext = path.extname(target), stem = target.slice(0, -ext.length);
      for (let i = 2; fs.existsSync(target); i++) target = `${stem}-${i}${ext}`;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, target);
    const relOut = path.relative(ROOT, target).split(path.sep).join('/');
    console.log(`  ✎ ${relOut}  (${body.length} B)`);
    json(res, 200, { ok: true, path: relOut, size: body.length });
  });
}

const clients = new Set();

function send(res, file, status = 200) {
  res.writeHead(status, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith(ADMIN_API)) return adminApi(req, res, url);

  if (url.pathname === '/__astro/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || /[\\/](\.|node_modules)/.test(path.relative(ROOT, file))) {
    res.writeHead(403).end();
    return;
  }

  fs.stat(file, (err, stat) => {
    if (!err && stat.isFile()) return send(res, file);
    if (!err && stat.isDirectory() && fs.existsSync(path.join(file, 'index.html'))) return send(res, path.join(file, 'index.html'));
    // SPA-фолбек: шляхи без розширення → оболонка застосунку
    if (!path.extname(rel)) return send(res, path.join(ROOT, 'index.html'));
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
  });
});

let timer;
function notify(file) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const data = `event: change\ndata: ${JSON.stringify({ file: '/' + file.split(path.sep).join('/') })}\n\n`;
    for (const c of clients) c.write(data);
    console.log(`  ↻ ${file}`);
  }, 40);
}

for (const dir of ['src', 'astro', 'public']) {
  const abs = path.join(ROOT, dir);
  if (fs.existsSync(abs)) fs.watch(abs, { recursive: true }, (_, f) => f && notify(path.join(dir, f)));
}
fs.watch(ROOT, (_, f) => f && /\.(js|html|webmanifest)$/.test(f) && notify(f));

setInterval(() => {
  for (const c of clients) c.write(': ping\n\n');
}, 25000);

server.listen(PORT, HOST, () => {
  console.log(`\n  🚀 AstroCastom  →  http://${HOST}:${PORT}/\n`);
});
