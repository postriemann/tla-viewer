import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { scratchExamples, emptyDir, startViewer, runCli } from './support/viewer.js';

let examples, viewer;
before(async () => {
  examples = await scratchExamples();
  viewer = await startViewer({ dir: examples.dir });
});
after(async () => {
  await viewer?.stop();
  await examples?.remove();
});

const get = p => fetch(viewer.url + p);

test('lists the specs it finds', async () => {
  const res = await get('/api/specs');
  assert.equal(res.status, 200);
  const { specs } = await res.json();
  assert.deepEqual(specs.map(s => [s.id, s.result?.status ?? null]), [['DieHard.tla', null], ['TwoPhase.tla', 'error']]);
  assert.deepEqual(specs[1].files, { tla: 'TwoPhase.tla', cfg: 'TwoPhase.cfg', output: 'TwoPhase.out' });
  assert.deepEqual(specs[1].counts, { variables: 4, actions: 7, properties: 3, models: 1 });
  assert.equal(specs[0].counts.models, 2);
});

test('serves a spec with its result and trace', async () => {
  const res = await get('/api/spec?id=TwoPhase.tla');
  assert.equal(res.status, 200);
  const spec = await res.json();
  assert.equal(spec.module, 'TwoPhase');
  assert.equal(spec.result.headline, 'TCConsistent is violated.');
  assert.equal(spec.trace.length, 10);
  assert.match(spec.source, /^-+ MODULE TwoPhase -+/);
});

test('only serves specs it found', async () => {
  for (const id of ['../package.json', 'Nope.tla', '/etc/passwd', '']) {
    assert.equal((await get(`/api/spec?id=${encodeURIComponent(id)}`)).status, 404, id);
  }
});

test('serves the page, and nothing outside public/', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>TLA Viewer<\/title>/);
  const lexer = await get('/lexer.js');
  assert.match(lexer.headers.get('content-type'), /javascript/);
  for (const [file, type] of [['/favicon.svg', 'image/svg+xml'], ['/favicon-32.png', 'image/png'], ['/apple-touch-icon.png', 'image/png']]) {
    assert.equal((await get(file)).headers.get('content-type'), type, file);
  }
  for (const p of ['/..%2fpackage.json', '/%2e%2e/src/server.js', '/..%2f..%2fpackage.json']) {
    assert.notEqual((await get(p)).status, 200, p);
  }
});

// Reads the live-update stream until it has seen what the test waits for.
async function listen(url) {
  const controller = new AbortController();
  const res = await fetch(url + '/api/events', { signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let received = '';
  return {
    async waitFor(pattern, ms) {
      const deadline = Date.now() + ms;
      while (!pattern.test(received)) {
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timed out waiting for ${pattern}; got ${JSON.stringify(received)}`);
        const chunk = await Promise.race([reader.read(), new Promise(r => setTimeout(() => r({}), left))]);
        if (chunk.value) received += decoder.decode(chunk.value);
      }
    },
    close: () => controller.abort(),
  };
}

test('tells open pages when a spec changes', async () => {
  const events = await listen(viewer.url);
  try {
    await events.waitFor(/connected/, 2000);
    const file = path.join(examples.dir, 'DieHard.tla');
    await writeFile(file, (await readFile(file, 'utf8')) + '\n');
    await events.waitFor(/data: change/, 5000);
  } finally {
    events.close();
  }
});

test('--dev tells pages they can reload themselves', async () => {
  const v = await startViewer({ dir: examples.dir, flags: ['--dev'] });
  const events = await listen(v.url);
  try {
    await events.waitFor(/event: hello\ndata: dev/, 2000);
  } finally {
    events.close();
    await v.stop();
  }
});

test('picks up new specs without a restart', async () => {
  await writeFile(path.join(examples.dir, 'Counter.tla'), [
    '---- MODULE Counter ----',
    'EXTENDS Naturals',
    'VARIABLE x \\* How far we have counted.',
    'Init == x = 0',
    "Next == x' = x + 1",
    '====',
  ].join('\n'));
  const { specs } = await (await get('/api/specs')).json();
  assert.ok(specs.some(s => s.id === 'Counter.tla'));
  const counter = await (await get('/api/spec?id=Counter.tla')).json();
  assert.deepEqual(counter.variables.map(v => [v.name, v.doc, v.init]), [['x', 'How far we have counted.', 'x = 0']]);
  assert.equal(counter.actions.length, 1);
  assert.equal(counter.actions[0].inline, "x' = x + 1");
});

// Starts a check through the API and waits for it to finish.
async function checkSpec(id) {
  const res = await fetch(`${viewer.url}/api/check?id=${encodeURIComponent(id)}`, { method: 'POST', headers: { 'X-TLA-Viewer': '1' } });
  assert.equal(res.status, 202, await res.text());
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise(r => setTimeout(r, 100))) {
    const spec = await (await get(`/api/spec?id=${encodeURIComponent(id)}`)).json();
    assert.notEqual(spec.check?.status, 'failed', spec.check?.error);
    if (spec.check?.status !== 'running') return spec;
  }
  throw new Error(`check of ${id} did not finish`);
}

test('runs a check and shows its result in place of saved output', async () => {
  const spec = await checkSpec('DieHard.tla');
  assert.equal(spec.check.status, 'done');
  assert.equal(spec.resultFrom, 'viewer');
  assert.equal(spec.result.headline, 'NotSolved is violated.');
  assert.equal(spec.result.stats.engine, spec.checker);
  assert.equal(spec.trace.length, 7);
  assert.deepEqual(spec.properties.map(p => [p.name, p.status]), [['TypeOK', 'held'], ['NotSolved', 'violated']]);
  assert.equal(spec.check.stale, false);
  const { specs } = await (await get('/api/specs')).json();
  assert.equal(specs.find(s => s.id === 'DieHard.tla').result.status, 'error');
});

test('marks a result out of date when the spec changes', async () => {
  const file = path.join(examples.dir, 'DieHard.tla');
  await writeFile(file, (await readFile(file, 'utf8')) + '\\* edited\n');
  const spec = await (await get('/api/spec?id=DieHard.tla')).json();
  assert.equal(spec.check.stale, true);
});

test('refuses checks it should not run', async () => {
  const post = (id, headers = { 'X-TLA-Viewer': '1' }) => fetch(`${viewer.url}/api/check?id=${encodeURIComponent(id)}`, { method: 'POST', headers });
  assert.equal((await post('DieHard.tla', {})).status, 403, 'without the header another site could send');
  assert.equal((await post('Nope.tla')).status, 404);
  const noModel = await post('Counter.tla');
  assert.equal(noModel.status, 409);
  assert.match((await noModel.json()).error, /Add Counter\.cfg/);
  const cancel = await fetch(`${viewer.url}/api/check?id=DieHard.tla`, { method: 'DELETE', headers: { 'X-TLA-Viewer': '1' } });
  assert.equal(cancel.status, 404, 'nothing is running');
});

test('serves each model of a spec, and checks and runs it', async () => {
  const spec = await (await get('/api/spec?id=DieHard.tla&model=DieHard_typeok')).json();
  assert.deepEqual(spec.models.map(m => m.name), ['DieHard', 'DieHard_typeok']);
  assert.equal(spec.model, 'DieHard_typeok');
  assert.deepEqual(spec.properties.map(p => p.name), ['TypeOK']);
  const post = path => fetch(viewer.url + path, { method: 'POST', headers: { 'X-TLA-Viewer': '1' } });
  assert.equal((await post('/api/check?id=DieHard.tla&model=DieHard_typeok')).status, 202);
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise(r => setTimeout(r, 100))) {
    const s = await (await get('/api/spec?id=DieHard.tla&model=DieHard_typeok')).json();
    assert.notEqual(s.check?.status, 'failed', s.check?.error);
    if (s.check?.status === 'done') { assert.equal(s.result?.status, 'ok', JSON.stringify(s.result)); break; }
  }
  // The other model's result is its own.
  const other = await (await get('/api/spec?id=DieHard.tla')).json();
  assert.equal(other.model, 'DieHard');
  const run = await (await post('/api/example?id=DieHard.tla&model=DieHard_typeok')).json();
  assert.ok(['length', 'deadlock'].includes(run.ended), JSON.stringify(run).slice(0, 200));
  assert.ok(run.trace.length >= 2);
  assert.equal((await fetch(`${viewer.url}/api/example?id=DieHard.tla`, { method: 'POST' })).status, 403);
});

test('says how a check stopped when the checker reports nothing', async () => {
  const v = await startViewer({ dir: examples.dir, env: { EVERYSTATE_BINARY: '/usr/bin/false' } });
  try {
    const res = await fetch(`${v.url}/api/check?id=TwoPhase.tla`, { method: 'POST', headers: { 'X-TLA-Viewer': '1' } });
    assert.equal(res.status, 202);
    let spec;
    for (const deadline = Date.now() + 5000; Date.now() < deadline; await new Promise(r => setTimeout(r, 50))) {
      spec = await (await fetch(`${v.url}/api/spec?id=TwoPhase.tla`)).json();
      if (spec.check?.status !== 'running') break;
    }
    assert.equal(spec.check.status, 'failed');
    assert.equal(spec.check.error, 'everystate exited with code 1 without reporting a result.');
    // The saved output is still shown.
    assert.equal(spec.result.headline, 'TCConsistent is violated.');
  } finally {
    await v.stop();
  }
});

test('--help prints usage', async () => {
  const { code, stdout } = await runCli(['--help']);
  assert.equal(code, 0);
  assert.match(stdout, /^Usage: tla-viewer \[dir\]/);
});

test('refuses a directory that does not exist', async () => {
  const { code, stderr } = await runCli(['no/such/dir']);
  assert.equal(code, 1);
  assert.match(stderr, /is not a directory/);
});

test('uses ./specs when no directory is given', async () => {
  const project = await scratchExamples('specs');
  const v = await startViewer({ cwd: project.dir });
  try {
    assert.match(v.output(), /2 specs in specs/);
    const { specs } = await (await fetch(v.url + '/api/specs')).json();
    assert.equal(specs.length, 2);
  } finally {
    await v.stop();
    await project.remove();
  }
});

test('starts on an empty directory and says so', async () => {
  const empty = await emptyDir();
  const v = await startViewer({ dir: empty.dir });
  try {
    assert.match(v.output(), /0 specs in .*\nNo \.tla files found yet/);
    const { specs } = await (await fetch(v.url + '/api/specs')).json();
    assert.deepEqual(specs, []);
  } finally {
    await v.stop();
    await empty.remove();
  }
});
