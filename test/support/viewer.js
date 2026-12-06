// Runs the real CLI for end-to-end tests.

import { spawn } from 'node:child_process';
import { cp, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'tla-viewer.js');
const EXAMPLES = path.join(ROOT, 'examples', 'specs');

// A scratch directory holding a copy of the example specs (in `into`), so tests can change files freely.
export async function scratchExamples(into = '.') {
  const dir = await mkdtemp(path.join(tmpdir(), 'tla-viewer-'));
  await mkdir(path.join(dir, into), { recursive: true });
  await cp(EXAMPLES, path.join(dir, into), { recursive: true });
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

export async function emptyDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'tla-viewer-'));
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

// Starts the viewer on a free port and resolves once it prints its URL.
export function startViewer({ dir, cwd = process.cwd(), flags = [], env = {} } = {}) {
  const args = [CLI, ...(dir ? [dir] : []), '--port', '0', '--no-open', ...flags];
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const stop = () => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error(`viewer did not start:\n${output}`)); }, 10_000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      const m = /→ (http:\/\/\S+)/.exec(output);
      if (m) { clearTimeout(timer); resolve({ url: m[1], output: () => output, stop }); }
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`viewer exited with ${code}:\n${output}`)); });
  });
}

// Runs the CLI to completion, for commands that exit on their own.
export function runCli(args, { cwd = process.cwd() } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', c => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
    child.once('exit', code => resolve({ code, stdout, stderr }));
  });
}
