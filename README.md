<img src=".github/banner.png" alt="TLA Viewer: explore TLA+ specifications" width="100%">

[![CI](https://github.com/postriemann/tla-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/postriemann/tla-viewer/actions/workflows/ci.yml)

See what your TLA+ specs model, in the browser: the state variables, the actions that change them, the invariants and properties TLC checks, and any counterexample TLC found, one step at a time.

```sh
npx tla-viewer
```

Run it in a project and it finds every `.tla` file under `./specs` (or the current directory if there is no `specs/`), starts a local server and opens the viewer. The page updates when you save a file.

## What it shows

- **Specs:** every module found, with its summary and the result of the last TLC run.
- **Overview:** the module comment, constants with the values the model gives them, and each variable with its comment, type (from the type invariant) and initial value. For variables that take a few string values, it shows which actions move them between values. It also lists each action in the next-state relation with what it needs (its conditions), what it changes and what it keeps.
- **Properties:** each invariant and temporal property, with its definition and whether it held.
- **Trace:** TLC's counterexample, step by step, listing only what changed in each step.
- **Source:** the spec and its model, with operators shown as symbols (∧, ∈, ≜) or ASCII.

## Where it looks

| File | Used for |
| --- | --- |
| `Spec.tla` | The module. Every `.tla` file under the directory is listed. |
| `Spec.cfg` | The model TLC checks: which formula is the spec, constant values, invariants and properties. |
| `Spec.out` (or `.tlc.out`, `.tlc`, `.log`) | TLC's console output: the result, statistics and error trace. |

To get TLC output the viewer can read, save it next to the spec:

```sh
java -jar tla2tools.jar Spec.tla | tee Spec.out
```

It skips `node_modules`, hidden directories, TLC's `states/` directory, Toolbox `*.toolbox` directories and the `*_TTrace_*.tla` files TLC writes after a violation.

## Options

```
tla-viewer [dir] [options]

  -p, --port <n>   Port to listen on (default 4747, or the next free one)
  --host <host>    Host to bind (default 127.0.0.1)
  --no-open        Don't open a browser
  -h, --help       Show this help
```

## How it reads specs

The viewer has its own lightweight reader, not SANY, so it needs no Java and no dependencies. It relies on common layout conventions: top-level definitions start in column 1, and bulleted `/\` and `\/` lists are aligned. When it can't work something out, it shows the source instead of guessing. Without a `.cfg`, it finds invariants from `THEOREM Spec => []Inv` and from names like `TypeOK`, and marks them as not checked.

## Development

The viewer needs Node 22 or later and has no dependencies. The repo has a Nix flake that provides Node and the Chromium build Playwright needs. With [direnv](https://direnv.net), run `direnv allow` once and the shell loads whenever you `cd` in. Without it, use `nix develop`.

Entering the shell installs npm dependencies whenever `package-lock.json` has changed, so there is no separate install step.

```sh
npm run dev           # serve examples/specs; restarts on src/ changes, reloads the page on public/ changes
npm test              # analyzer, server and CLI tests (node:test)
npm run test:watch    # the same, rerunning on changes
npm run test:e2e      # browser tests (Playwright)
```

Both test suites start the real CLI on a free port against a scratch copy of `examples/specs`, so they can edit files to check live updates.

Playwright only runs with browsers built for its exact version. The shell pins `@playwright/test` to the version of the browsers in the flake's nixpkgs, so after `nix flake update` it re-pins itself the next time you enter the shell. If the two ever differ, `npm run test:e2e` stops with a message saying so.

- `src/tla.js`, `src/cfg.js` and `src/tlc.js` read modules, model configs and TLC output.
- `src/spec.js` combines them into what the page shows.
- `src/scan.js` and `src/server.js` find specs on disk and serve the page and a small JSON API.
- `public/` is the page itself: plain HTML, CSS and JS modules, with no build step. `public/lexer.js` is shared with the server.

`examples/specs/TwoPhase.out` is a hand-written sample in TLC's output format. Its trace follows the spec's actions, but its statistics are made up. Run TLC to get real ones.
