// Serves the viewer and a small JSON API over the specs directory. Everything is re-read on each
// request, so the page always shows what is on disk; a file watcher tells open pages to refresh.

import http from 'node:http';
import { existsSync, watch } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSpecs, getSpec, findSpec, fingerprint } from './scan.js';
import { runCheck, ENGINE } from './check.js';
import { explore, tlaToJson } from './explore.js';
import { parseCfg } from './cfg.js';
import { parseValue } from './tlc.js';
import { lex } from '../public/lexer.js';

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

  // The latest check run for each spec, kept in memory while the viewer runs. A run is
  // { status: 'running' | 'done' | 'failed', startedAt, finishedAt, output, hash, error, previous, controller },
  // where `previous` is the last finished run, shown until this one finishes.
  const runs = new Map();
  const changed = () => broadcast('data: change\n\n');

  async function startCheck(id) {
    const file = await findSpec(root, id);
    if (!file) return [404, { error: 'No spec with that id' }];
    if (!existsSync(file.slice(0, -'.tla'.length) + '.cfg')) {
      return [409, { error: `Add ${path.basename(file, '.tla')}.cfg next to the spec to say what to check.` }];
    }
    const current = runs.get(id);
    if (current?.status === 'running') return [409, { error: 'A check is already running for this spec.' }];
    const run = {
      status: 'running', startedAt: Date.now(), hash: await fingerprint(file), controller: new AbortController(),
      previous: current?.status === 'done' ? current : current?.previous ?? null,
    };
    runs.set(id, run);
    changed();
    runCheck(file, { signal: run.controller.signal })
      .then(({ output }) => Object.assign(run, { status: 'done', output, finishedAt: Date.now(), previous: null }))
      .catch(err => {
        if (err.name !== 'AbortError') return Object.assign(run, { status: 'failed', error: err.message, finishedAt: Date.now() });
        if (run.previous) runs.set(id, run.previous); else runs.delete(id);
      })
      .finally(changed);
    return [202, { status: 'running' }];
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/specs') return json(res, { root: path.basename(root), specs: await listSpecs(root, runs) });
      if (url.pathname === '/api/spec') {
        const spec = await getSpec(root, url.searchParams.get('id') || '', runs);
        return spec ? json(res, { ...spec, checker: ENGINE }) : json(res, { error: 'No spec with that id' }, 404);
      }
      if (url.pathname === '/api/check' || url.pathname === '/api/explore') {
        if (req.method !== 'POST' && !(url.pathname === '/api/check' && req.method === 'DELETE')) {
          return json(res, { error: 'Use POST (or DELETE to cancel a check)' }, 405);
        }
        // Our page sends this header. A page on another site can't without a CORS preflight, which
        // this server never approves, so other sites can't start checks.
        if (req.headers['x-tla-viewer'] !== '1') return json(res, { error: 'Missing the X-TLA-Viewer header' }, 403);
      }
      if (url.pathname === '/api/explore') {
        const [status, body] = await exploreSpec(root, runs, url.searchParams.get('id') || '', await readJson(req));
        return json(res, body, status);
      }
      if (url.pathname === '/api/check') {
        const id = url.searchParams.get('id') || '';
        if (req.method === 'DELETE') {
          const run = runs.get(id);
          if (run?.status !== 'running') return json(res, { error: 'No check is running for this spec' }, 404);
          run.controller.abort();
          return json(res, { status: 'cancelling' }, 202);
        }
        const [status, body] = await startCheck(id);
        return json(res, body, status);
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
  server.on('close', () => {
    watchers.forEach(w => w.close());
    for (const run of runs.values()) if (run.status === 'running') run.controller.abort();
  });
  return server;
}

// One step of exploring a spec: what can happen after `path`. See explore.js. With `fromTrace`, the
// path is the spec's current trace (its counterexample), returned as `path` so the page can keep it.
async function exploreSpec(root, runs, id, body) {
  const file = await findSpec(root, id);
  if (!file) return [404, { error: 'No spec with that id' }];
  const config = await readFile(file.slice(0, -'.tla'.length) + '.cfg', 'utf8').catch(() => null);
  if (config == null) return [409, { error: `Add ${path.basename(file, '.tla')}.cfg next to the spec to say what to explore.` }];
  if (!Array.isArray(body?.path) && !body?.fromTrace) return [400, { error: 'Send { path: [...] } or { fromTrace: true }' }];
  const spec = await getSpec(root, id, runs);
  const steps = body.fromTrace ? spec.trace.filter(s => s.kind === 'state') : null;
  if (steps && !steps.length) return [409, { error: 'This spec has no trace to step through.' }];
  const runPath = steps ? steps.map(s => ({
    action: s.action?.name ?? null,
    label: s.action?.name ? `${s.action.name}${s.action.args ? `(${s.action.args})` : ''}` : null,
    state: Object.fromEntries(Object.entries(s.vars).map(([k, v]) => [k, tlaToJson(parseValue(v))])),
  })) : body.path;
  // Modules the spec EXTENDS or INSTANCEs are found next to it; standard modules come with everystate.
  const modules = {};
  for (const name of await readdir(path.dirname(file))) {
    if (name.endsWith('.tla')) modules[name.slice(0, -'.tla'.length)] = await readFile(path.join(path.dirname(file), name), 'utf8');
  }
  const modelValues = parseCfg(config).constants.flatMap(c => lex(c.value).filter(t => t.k === 'id').map(t => t.t));
  try {
    const result = explore({ root: spec.module, modules, config, vars: spec.variables.map(v => v.name), path: runPath, modelValues });
    return [200, steps ? { ...result, path: runPath } : result];
  } catch (err) {
    return [200, { error: err.message }];
  }
}

async function readJson(req, limit = 1 << 20) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('Request body too large');
  }
  try { return JSON.parse(body); } catch { return null; }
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
