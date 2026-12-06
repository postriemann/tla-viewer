// Finds the specs under a directory and loads each one with its models (configs) and TLC output.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildSpec, summarizeSpec } from './spec.js';
import { looksLikeTlcOutput } from './tlc.js';
import { parseCfg } from './cfg.js';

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

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The models (TLC configs) a spec can be checked with. Spec.cfg is its own. Another .cfg in the same
// folder belongs to it if it is named after it (Spec_small.cfg, Spec-small.cfg, Spec.small.cfg), or if
// no module has its name and this is the module that defines what it checks: its SPECIFICATION (or
// INIT and NEXT), and as many of its invariants and properties as any module in the folder does.
export async function modelsFor(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, '.tla');
  const names = await readdir(dir).catch(() => []);
  const modules = names.filter(n => n.endsWith('.tla') && !GENERATED.test(n)).map(n => n.slice(0, -'.tla'.length)).sort();
  const sources = new Map();
  const defines = async (module, name) => {
    if (!sources.has(module)) sources.set(module, await readIfExists(path.join(dir, `${module}.tla`)) ?? '');
    return new RegExp(`^${escapeRe(name)}\\b[^=\\n]*==`, 'm').test(sources.get(module));
  };
  const models = [];
  for (const name of names.filter(n => n.endsWith('.cfg')).map(n => n.slice(0, -'.cfg'.length)).sort()) {
    const model = { name, cfgFile: path.join(dir, `${name}.cfg`) };
    if (name === base || ['_', '-', '.'].some(sep => name.startsWith(base + sep))) { models.push(model); continue; }
    if (modules.includes(name)) continue;
    const cfg = parseCfg(await readFile(model.cfgFile, 'utf8'));
    const spec = cfg.specification ? [cfg.specification] : [cfg.init, cfg.next].filter(Boolean);
    if (!spec.length) continue;
    const checks = [...cfg.invariants, ...cfg.properties];
    let best = null, bestScore = -1;
    for (const module of modules) {
      if (!(await Promise.all(spec.map(n => defines(module, n)))).every(Boolean)) continue;
      const score = (await Promise.all(checks.map(n => defines(module, n)))).filter(Boolean).length;
      if (score > bestScore) { best = module; bestScore = score; }
    }
    if (best === base) models.push(model);
  }
  return models.sort((a, b) => (b.name === base) - (a.name === base) || a.name.localeCompare(b.name));
}

// Identifies what a check ran against, so a result can tell when the spec has changed since.
export async function fingerprint(file, cfgFile) {
  const [source, cfgSource] = await Promise.all([readFile(file, 'utf8'), cfgFile ? readIfExists(cfgFile) : null]);
  return createHash('sha256').update(source).update('\0').update(cfgSource ?? '').digest('hex');
}

const runKey = (id, model) => `${id}#${model ?? ''}`;

// Loads a spec with one of its models (by name; the first, normally Spec.cfg, if none is given).
// `runs` holds the check runs from the viewer (see server.js): a finished run's result takes the place
// of output saved next to the model; while a check runs, the previous result stays.
export async function loadSpec(root, file, runs = new Map(), modelName = null) {
  const base = file.slice(0, -'.tla'.length);
  const source = await readFile(file, 'utf8');
  const models = await modelsFor(file);
  const model = models.find(m => m.name === modelName) ?? models[0] ?? null;
  const cfgSource = model ? await readIfExists(model.cfgFile) : null;
  // Saved output goes with its model: Spec.out for Spec.cfg, Spec_small.out for Spec_small.cfg.
  const outputBase = model ? model.cfgFile.slice(0, -'.cfg'.length) : base;
  let outputFile = null, outputSource = null;
  for (const suffix of OUTPUT_SUFFIXES) {
    const text = await readIfExists(outputBase + suffix);
    if (text && looksLikeTlcOutput(text)) { outputFile = outputBase + suffix; outputSource = text; break; }
  }
  const id = toId(root, file);
  const files = {
    tla: id,
    cfg: model ? toId(root, model.cfgFile) : null,
    output: outputFile ? toId(root, outputFile) : null,
  };
  const run = runs.get(runKey(id, model?.name));
  const finished = run?.status === 'done' ? run : run?.previous ?? null;
  if (finished) outputSource = finished.output;
  const version = await fingerprint(file, model?.cfgFile);
  const check = run && {
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: finished?.finishedAt ?? null,
    error: run.error ?? null,
    stale: !!finished && finished.hash !== version,
  };
  const extra = {
    models: models.map(m => ({ name: m.name, file: toId(root, m.cfgFile) })),
    model: model?.name ?? null,
    version,
    check,
    resultFrom: finished ? 'viewer' : outputFile ? 'file' : null,
  };
  try {
    return { ...buildSpec({ id, source, cfgSource, outputSource, files }), ...extra };
  } catch (err) {
    // A spec the reader can't follow should still show up, with its source.
    return { id, files, module: path.basename(base), doc: '', error: String(err.message || err), source, cfgSource, constants: [], variables: [], actions: [], properties: [], lifecycles: [], definitions: [], theorems: [], extends: [], spec: {}, result: null, trace: [], ...extra };
  }
}

export async function findSpec(root, id) {
  return (await findSpecFiles(root)).find(f => toId(root, f) === id) ?? null;
}

export async function findModel(file, name) {
  const models = await modelsFor(file);
  return models.find(m => m.name === name) ?? models[0] ?? null;
}

export async function listSpecs(root, runs = new Map()) {
  const files = await findSpecFiles(root);
  const specs = await Promise.all(files.map(f => loadSpec(root, f, runs)));
  return specs.map(summarizeSpec);
}

export async function getSpec(root, id, runs = new Map(), model = null) {
  const file = await findSpec(root, id);
  return file ? loadSpec(root, file, runs, model) : null;
}

export { runKey };
