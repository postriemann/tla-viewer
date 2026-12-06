// Model-checks a spec with everystate, a TLC-compatible checker that needs no Java.
// It writes TLC's output format, so results are read exactly like a saved TLC run.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
  if (existsSync(native)) return { file: native, args: ['-workers', 'auto'], json: false };
  // Otherwise the launcher falls back to the WebAssembly build, which only reports JSON.
  return { file: process.execPath, args: [path.join(PACKAGE, 'bin', 'everystate.mjs'), '-json'], json: true };
}

// Checks Spec.tla against Spec.cfg next to it. Resolves with the output in TLC's format; rejects with
// an AbortError if `signal` aborts first.
export function runCheck(tlaFile, { signal } = {}) {
  const { file, args, json } = command();
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args, path.basename(tlaFile)], { cwd: path.dirname(tlaFile), signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', code => {
      if (!json) return resolve({ output, exitCode: code });
      try {
        resolve({ output: tlcFromJson(output.slice(output.indexOf('{')), ENGINE), exitCode: code });
      } catch {
        resolve({ output, exitCode: code });
      }
    });
  });
}
