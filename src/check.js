// Model-checks a spec with everystate, a TLC-compatible checker that needs no Java, and asks it for
// example runs. It writes TLC's output format, so results are read exactly like a saved TLC run.

import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tlcFromJson } from './tlc.js';

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.resolve('everystate'))), '..');
export const ENGINE = `everystate ${JSON.parse(readFileSync(path.join(PACKAGE, 'package.json'), 'utf8')).version}`;

// The prebuilt binary for this platform if there is one. We run it directly rather than through
// everystate's launcher, so that cancelling a check stops the search itself.
function command() {
  const exe = process.platform === 'win32' ? 'everystate.exe' : 'everystate';
  const native = process.env.EVERYSTATE_BINARY || path.join(PACKAGE, 'native', `${process.platform}-${process.arch}`, exe);
  if (existsSync(native)) return { file: native, args: [], json: false };
  // Otherwise the launcher falls back to the WebAssembly build, which only reports JSON.
  return { file: process.execPath, args: [path.join(PACKAGE, 'bin', 'everystate.mjs'), '-json'], json: true };
}

function run(file, args, { cwd, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ output, exitCode: code }));
  });
}

// Checks Spec.tla against a model (a .cfg in the same folder; Spec.cfg if none is given). Resolves with
// the output in TLC's format; rejects with an AbortError if `signal` aborts first.
export async function runCheck(tlaFile, { config, signal } = {}) {
  const { file, args, json } = command();
  const options = json ? [] : ['-workers', 'auto'];
  if (config) options.push('-config', path.basename(config));
  const { output, exitCode } = await run(file, [...args, ...options, path.basename(tlaFile)], { cwd: path.dirname(tlaFile), signal });
  if (!json) return { output, exitCode };
  try {
    return { output: tlcFromJson(output.slice(output.indexOf('{')), ENGINE), exitCode };
  } catch {
    return { output, exitCode };
  }
}

// An example run sets aside what the model checks and ends in one of two ways: at `length` states,
// through an invariant that the run's last state breaks on purpose, or earlier if no action can happen.
export const RUN_MODULE = 'TLAViewerExampleRun';
export const RUN_ENDS = 'TLAViewerExampleRunEnds';
const SECTION = /^\s*([A-Z_]+)\b/;
const DROPPED = new Set(['INVARIANT', 'INVARIANTS', 'PROPERTY', 'PROPERTIES', 'ACTION_CONSTRAINT', 'ACTION_CONSTRAINTS', 'CHECK_DEADLOCK', 'POSTCONDITION', 'ALIAS', 'VIEW']);
const SECTIONS = new Set([...DROPPED, 'SPECIFICATION', 'INIT', 'NEXT', 'CONSTANT', 'CONSTANTS', 'CONSTRAINT', 'CONSTRAINTS', 'SYMMETRY']);

export function exampleConfig(cfg) {
  let dropping = false;
  const kept = cfg.split('\n').filter(line => {
    const keyword = SECTION.exec(line)?.[1];
    if (keyword && SECTIONS.has(keyword)) dropping = DROPPED.has(keyword);
    return !dropping;
  });
  return [...kept, `INVARIANT ${RUN_ENDS}`, 'CHECK_DEADLOCK TRUE', ''].join('\n');
}

// Simulates one random run of Spec.tla under a model, from a copy of the spec's folder (so nothing is
// written next to the spec). Resolves with the output in TLC's format and the seed that repeats it.
export async function runExample(tlaFile, { config, length = 15, seed = randomInt(2 ** 31) } = {}) {
  const { file, json } = command();
  if (json) throw new Error(`Example runs need everystate's native binary, which isn't available for ${process.platform}-${process.arch}.`);
  const dir = path.dirname(tlaFile);
  const work = await mkdtemp(path.join(tmpdir(), 'tla-viewer-run-'));
  try {
    for (const name of await readdir(dir)) {
      if (name.endsWith('.tla')) await copyFile(path.join(dir, name), path.join(work, name));
    }
    await writeFile(path.join(work, `${RUN_MODULE}.tla`), [
      `---- MODULE ${RUN_MODULE} ----`,
      `EXTENDS ${path.basename(tlaFile, '.tla')}, Naturals, TLC`,
      `${RUN_ENDS} == TLCGet("level") < ${length}`,
      '====', '',
    ].join('\n'));
    await writeFile(path.join(work, `${RUN_MODULE}.cfg`), exampleConfig(await readFile(config, 'utf8')));
    const args = ['-simulate', 'num=1', '-depth', String(length), '-seed', String(seed), `${RUN_MODULE}.tla`];
    const { output } = await run(file, args, { cwd: work });
    return { output, seed, length };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
