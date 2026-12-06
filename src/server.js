// Serves the viewer and a small JSON API over the specs directory. Everything is re-read on each
// request, so the page always shows what is on disk; a file watcher tells open pages to refresh.

import http from 'node:http';
import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSpecs, getSpec, findSpec, findModel, fingerprint, runKey } from './scan.js';
import { runCheck, runExample, ENGINE, RUN_ENDS } from './check.js';
import { parseTlcOutput, looksLikeTlcOutput } from './tlc.js';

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

  // The latest check run for each spec and model, kept in memory while the viewer runs. A run is
  // { status: 'running' | 'done' | 'failed', startedAt, finishedAt, output, hash, error, previous, controller },
  // where `previous` is the last finished run, shown until this one finishes.
  const runs = new Map();
  const changed = () => broadcast('data: change\n\n');

  async function startCheck(id, modelName) {
    const file = await findSpec(root, id);
    if (!file) return [404, { error: 'No spec with that id' }];
    const model = await findModel(file, modelName);
    if (!model) return [409, { error: `Add ${path.basename(file, '.tla')}.cfg next to the spec to say what to check.` }];
    const key = runKey(id, model.name);
    const current = runs.get(key);
    if (current?.status === 'running') return [409, { error: 'A check is already running for this model.' }];
    const run = {
      status: 'running', startedAt: Date.now(), hash: await fingerprint(file, model.cfgFile), controller: new AbortController(),
      previous: current?.status === 'done' ? current : current?.previous ?? null,
    };
    runs.set(key, run);
    changed();
    runCheck(file, { config: model.cfgFile, signal: run.controller.signal })
      .then(({ output, exitCode, signal }) => {
        // everystate always reports something; if it stopped without doing so (it crashed, or was
        // killed), say how it stopped rather than show an empty result.
        if (looksLikeTlcOutput(output)) return Object.assign(run, { status: 'done', output, finishedAt: Date.now(), previous: null });
        const how = signal ? `was stopped by ${signal}` : `exited with code ${exitCode}`;
        const said = output.trim() ? `: ${output.trim().slice(-300)}` : ' without reporting a result.';
        Object.assign(run, { status: 'failed', error: `everystate ${how}${said}`, finishedAt: Date.now() });
      })
      .catch(err => {
        if (err.name !== 'AbortError') return Object.assign(run, { status: 'failed', error: err.message, finishedAt: Date.now() });
        if (run.previous) runs.set(key, run.previous); else runs.delete(key);
      })
      .finally(changed);
    return [202, { status: 'running' }];
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/specs') return json(res, { root: path.basename(root), specs: await listSpecs(root, runs) });
      const id = url.searchParams.get('id') || '';
      const model = url.searchParams.get('model') || null;
      if (url.pathname === '/api/spec') {
        const spec = await getSpec(root, id, runs, model);
        return spec ? json(res, { ...spec, checker: ENGINE }) : json(res, { error: 'No spec with that id' }, 404);
      }
      if (url.pathname === '/api/check' || url.pathname === '/api/example') {
        if (req.method !== 'POST' && !(url.pathname === '/api/check' && req.method === 'DELETE')) {
          return json(res, { error: 'Use POST (or DELETE to cancel a check)' }, 405);
        }
        // Our page sends this header. A page on another site can't without a CORS preflight, which
        // this server never approves, so other sites can't start checks.
        if (req.headers['x-tla-viewer'] !== '1') return json(res, { error: 'Missing the X-TLA-Viewer header' }, 403);
      }
      if (url.pathname === '/api/example') {
        const [status, body] = await example(root, id, model);
        return json(res, body, status);
      }
      if (url.pathname === '/api/check') {
        if (req.method === 'DELETE') {
          const file = await findSpec(root, id);
          const m = file && await findModel(file, model);
          const run = m && runs.get(runKey(id, m.name));
          if (run?.status !== 'running') return json(res, { error: 'No check is running for this spec' }, 404);
          run.controller.abort();
          return json(res, { status: 'cancelling' }, 202);
        }
        const [status, body] = await startCheck(id, model);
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

// A random run of a spec under one of its models, to step through when there's no counterexample.
async function example(root, id, modelName) {
  const file = await findSpec(root, id);
  if (!file) return [404, { error: 'No spec with that id' }];
  const model = await findModel(file, modelName);
  if (!model) return [409, { error: `Add ${path.basename(file, '.tla')}.cfg next to the spec to make an example run.` }];
  try {
    const { output, seed, length } = await runExample(file, { config: model.cfgFile });
    const result = parseTlcOutput(output);
    const err = result.error;
    if (!result.trace.length) return [200, { error: err?.message ?? err?.detail ?? 'everystate did not produce a run.' }];
    const ended = err?.name === RUN_ENDS ? 'length' : err?.kind === 'deadlock' ? 'deadlock' : 'error';
    return [200, { trace: result.trace, ended, seed, length, message: ended === 'error' ? err?.message : null }];
  } catch (err) {
    return [200, { error: err.message }];
  }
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
