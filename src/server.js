// Serves the viewer and a small JSON API over the specs directory. Everything is re-read on each
// request, so the page always shows what is on disk; a file watcher tells open pages to refresh.

import http from 'node:http';
import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSpecs, getSpec } from './scan.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

// With `dev`, pages also reload when the viewer's own files change (for working on the viewer).
export function createServer({ root, dev = false }) {
  const clients = new Set();
  const watchers = [];
  const broadcast = message => { for (const res of clients) res.write(message); };
  const watchDir = (dir, wanted, message) => {
    let timer = null;
    try {
      watchers.push(watch(dir, { recursive: true }, (_event, file) => {
        if (file && !wanted.test(String(file))) return;
        clearTimeout(timer);
        timer = setTimeout(() => broadcast(message), 150);
      }));
    } catch {
      // Recursive watching isn't available everywhere (older Node on Linux); pages just won't auto-refresh.
    }
  };
  watchDir(root, /\.(tla|cfg|out|log|tlc)$/, 'data: change\n\n');
  if (dev) watchDir(PUBLIC, /\.(html|js|css)$/, 'event: reload\ndata: public\n\n');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/specs') return json(res, { root: path.basename(root), specs: await listSpecs(root) });
      if (url.pathname === '/api/spec') {
        const spec = await getSpec(root, url.searchParams.get('id') || '');
        return spec ? json(res, spec) : json(res, { error: 'No spec with that id' }, 404);
      }
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(dev ? 'event: hello\ndata: dev\n\n' : ': connected\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      return serveStatic(url.pathname, res);
    } catch (err) {
      json(res, { error: String(err.stack || err) }, 500);
    }
  });
  server.on('close', () => watchers.forEach(w => w.close()));
  return server;
}

function json(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function serveStatic(pathname, res) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}
