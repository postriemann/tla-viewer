<img src=".github/banner.png" alt="TLA Viewer: explore TLA+ specifications" width="100%">

[![CI](https://github.com/postriemann/tla-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/postriemann/tla-viewer/actions/workflows/ci.yml)

See what your TLA+ specs model, in the browser: the state variables, the actions that change them, the invariants and properties to check, and any counterexample, one step at a time. Model-check a spec from the page, with no Java needed.

```sh
npx tla-viewer
```

Run it in a project and it finds every `.tla` file under `./specs` (or the current directory if there is no `specs/`), starts a local server and opens the viewer. The page updates when you save a file.

## What it shows

- **Specs:** every module found, with its summary and the result of its last check.
- **Overview:** the module comment, constants with the values the model gives them, and each variable with its comment, type (from the type invariant) and initial value. For variables that take a few string values, it shows which actions move them between values. It also lists each action in the next-state relation with what it needs (its conditions), what it changes and what it keeps.
- **Properties:** each invariant and temporal property, with its definition and whether it held.
- **Trace:** the counterexample, step by step, listing only what changed in each step.
- **Source:** the spec and its model, with operators shown as symbols (∧, ∈, ≜) or ASCII, and a run alongside to step through with ← and → (Home and End jump to either end). The run is the counterexample if there is one, and otherwise an example run that everystate makes up at random (press **Another run** for a different one). For each step, the source highlights the action and notes, line by line, the values its parameters took, the conditions that held and what each update produced. In a counterexample's last state, the broken invariant is marked too.

## Checking a spec

Press **Run check** on a spec's overview. The viewer checks it against `Spec.cfg` with [everystate](https://github.com/mattzcarey/everystate), a TLC-compatible model checker that ships as a native binary for Linux, macOS and Windows (with a WebAssembly fallback), so there is nothing else to install. The page shows the result when the check finishes, and says so if you change the spec afterwards.

Results are kept while the viewer runs. everystate's authors check it against TLC on the tlaplus/Examples models, but it is not TLC. For TLC's own answer, run TLC and save its output next to the spec; the viewer reads that too:

```sh
java -jar tla2tools.jar Spec.tla | tee Spec.out
```

## Where it looks

| File | Used for |
| --- | --- |
| `Spec.tla` | The module. Every `.tla` file under the directory is listed. |
| `Spec.cfg`, and other `.cfg` files | Models to check: which formula is the spec, constant values, invariants and properties. See [Models](#models). |
| `Spec.out` (or `.tlc.out`, `.tlc`, `.log`) | Saved output from TLC or everystate for `Spec.cfg` (`Spec_small.out` for `Spec_small.cfg`): the result, statistics and error trace. A check run from the page takes its place. |

It skips `node_modules`, hidden directories, TLC's `states/` directory, Toolbox `*.toolbox` directories and the `*_TTrace_*.tla` files TLC writes after a violation.

## Models

A spec can have several models: TLC configs that set its constants and choose what to check. `Spec.cfg` is the spec's own. Another `.cfg` in the same folder belongs to it if it is named after it (`Spec_small.cfg`, `Spec-small.cfg`), or if no module has its name and this is the module that defines what it checks. When a spec has more than one, pick the model at the top of the page; the result, the check, the counterexample and the example run are each the model's own.

## Options

```
tla-viewer [dir] [options]

  -p, --port <n>   Port to listen on (default 4747, or the next free one)
  --host <host>    Host to bind (default 127.0.0.1)
  --no-open        Don't open a browser
  -h, --help       Show this help
```

## How it reads specs

The viewer has its own lightweight reader, not SANY, so it needs no Java. It relies on common layout conventions: top-level definitions start in column 1, and bulleted `/\` and `\/` lists are aligned. When it can't work something out, it shows the source instead of guessing. Without a `.cfg`, it finds invariants from `THEOREM Spec => []Inv` and from names like `TypeOK`, and marks them as not checked.

## Development

The viewer needs Node 22 or later. Its one dependency is everystate, pinned to an exact version because it is new and changing quickly. The repo has a Nix flake that provides Node and the Chromium build Playwright needs. With [direnv](https://direnv.net), run `direnv allow` once and the shell loads whenever you `cd` in. Without it, use `nix develop`.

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
- `src/check.js` runs everystate; `src/server.js` keeps each spec's latest run.
- `src/scan.js` and `src/server.js` find specs on disk and serve the page and a small JSON API.
- `public/` is the page itself: plain HTML, CSS and JS modules, with no build step. `public/lexer.js` is shared with the server.

`examples/specs/TwoPhase.out` is everystate's output for that spec, saved with the file path shortened, so the example shows a result before anything is run.
