#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { findSpecFiles } from '../src/scan.js';

const HELP = `Usage: tla-viewer [dir] [options]

Shows the TLA+ specs in a directory in your browser. With no dir, uses ./specs
if it exists, otherwise the current directory.

Options:
  -p, --port <n>   Port to listen on (default 4747, or the next free one)
  --host <host>    Host to bind (default 127.0.0.1)
  --no-open        Don't open a browser
  --dev            Also reload the page when the viewer's own files change
  -h, --help       Show this help`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', short: 'p' },
    host: { type: 'string', default: '127.0.0.1' },
    'no-open': { type: 'boolean', default: false },
    dev: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const root = path.resolve(positionals[0] ?? (existsSync('specs') ? 'specs' : '.'));
if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`tla-viewer: ${root} is not a directory`);
  process.exit(1);
}

const specs = await findSpecFiles(root);
const server = createServer({ root, dev: values.dev });
const wanted = values.port ? Number(values.port) : 4747;

function listen(port, attemptsLeft) {
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && !values.port && attemptsLeft > 0) return listen(port + 1, attemptsLeft - 1);
    console.error(`tla-viewer: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, values.host, () => {
    const url = `http://${values.host === '0.0.0.0' ? 'localhost' : values.host}:${server.address().port}`;
    const where = path.relative(process.cwd(), root) || '.';
    console.log(`TLA Viewer: ${specs.length} spec${specs.length === 1 ? '' : 's'} in ${where}`);
    if (!specs.length) console.log('No .tla files found yet. The page updates when you add some.');
    console.log(`→ ${url}`);
    if (!values['no-open']) openBrowser(url);
  });
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // No browser available; the URL is printed above.
  }
}

listen(wanted, 10);
