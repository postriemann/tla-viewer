// Finds the specs under a directory and loads each one with its config and TLC output.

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

export async function loadSpec(root, file) {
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
  try {
    return buildSpec({ id, source, cfgSource, outputSource, files });
  } catch (err) {
    // A spec the reader can't follow should still show up, with its source.
    return { id, files, module: path.basename(base), doc: '', error: String(err.message || err), source, cfgSource, constants: [], variables: [], actions: [], properties: [], lifecycles: [], definitions: [], theorems: [], extends: [], spec: {}, result: null, trace: [] };
  }
}

export async function listSpecs(root) {
  const files = await findSpecFiles(root);
  const specs = await Promise.all(files.map(f => loadSpec(root, f)));
  return specs.map(summarizeSpec);
}

export async function getSpec(root, id) {
  const files = await findSpecFiles(root);
  const file = files.find(f => toId(root, f) === id);
  return file ? loadSpec(root, file) : null;
}
