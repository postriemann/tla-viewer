// Finds the specs under a directory and loads each one with its config and TLC output.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildSpec, summarizeSpec } from './spec.js';
import { looksLikeTlcOutput } from './tlc.js';

const SKIP_DIRS = new Set(['node_modules', 'states']);
// TLC writes these next to a spec after a violation; they aren't specs anyone wrote.
const GENERATED = /_TTrace_\d+\.tla$/;
// TLC output saved next to Spec.tla, e.g. `java -jar tla2tools.jar Spec.tla | tee Spec.out`.
const OUTPUT_SUFFIXES = ['.out', '.tlc.out', '.tlc', '.log'];

export async function findSpecFiles(root) {
  const found = [];
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.name.endsWith('.toolbox')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith('.tla') && !GENERATED.test(e.name)) found.push(full);
    }
  }
  await walk(root);
  return found.sort();
}

const toId = (root, file) => path.relative(root, file).split(path.sep).join('/');
const readIfExists = file => readFile(file, 'utf8').catch(() => null);

// Identifies what a check ran against, so a result can tell when the spec has changed since.
export async function fingerprint(file) {
  const base = file.slice(0, -'.tla'.length);
  const [source, cfgSource] = await Promise.all([readFile(file, 'utf8'), readIfExists(base + '.cfg')]);
  return createHash('sha256').update(source).update('\0').update(cfgSource ?? '').digest('hex');
}

// `run` is the latest check run from the viewer, if any (see server.js). A finished run's result
// takes the place of TLC output saved on disk; while a check runs, the previous result stays.
export async function loadSpec(root, file, run = null) {
  const base = file.slice(0, -'.tla'.length);
  const source = await readFile(file, 'utf8');
  const cfgFile = base + '.cfg';
  const cfgSource = await readIfExists(cfgFile);
  let outputFile = null, outputSource = null;
  for (const suffix of OUTPUT_SUFFIXES) {
    const text = await readIfExists(base + suffix);
    if (text && looksLikeTlcOutput(text)) { outputFile = base + suffix; outputSource = text; break; }
  }
  const id = toId(root, file);
  const files = {
    tla: id,
    cfg: cfgSource != null ? toId(root, cfgFile) : null,
    output: outputFile ? toId(root, outputFile) : null,
  };
  const finished = run?.status === 'done' ? run : run?.previous ?? null;
  if (finished) outputSource = finished.output;
  const check = run && {
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: finished?.finishedAt ?? null,
    error: run.error ?? null,
    stale: !!finished && finished.hash !== await fingerprint(file),
  };
  try {
    return { ...buildSpec({ id, source, cfgSource, outputSource, files }), check, resultFrom: finished ? 'viewer' : outputFile ? 'file' : null };
  } catch (err) {
    // A spec the reader can't follow should still show up, with its source.
    return { id, files, module: path.basename(base), doc: '', error: String(err.message || err), source, cfgSource, constants: [], variables: [], actions: [], properties: [], lifecycles: [], definitions: [], theorems: [], extends: [], spec: {}, result: null, trace: [] };
  }
}

export async function findSpec(root, id) {
  return (await findSpecFiles(root)).find(f => toId(root, f) === id) ?? null;
}

export async function listSpecs(root, runs = new Map()) {
  const files = await findSpecFiles(root);
  const specs = await Promise.all(files.map(f => loadSpec(root, f, runs.get(toId(root, f)))));
  return specs.map(summarizeSpec);
}

export async function getSpec(root, id, runs = new Map()) {
  const file = await findSpec(root, id);
  return file ? loadSpec(root, file, runs.get(id)) : null;
}
