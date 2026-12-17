#!/usr/bin/env node
/**
 * Dev-сервер без залежностей: статика + SPA-фолбек + живе оновлення (SSE).
 *   node serve.js            → http://localhost:4321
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
