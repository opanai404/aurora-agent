# Contributing to Aurora

Thanks for considering a contribution. Aurora is a small, opinionated library,
so the bar is "would I be happy to explain this file to a stranger at a
conference?" — keep changes tight, documented, and traceable into the
architecture.

## Development setup

Aurora targets the **Bun** runtime (>= 1.2). It does not target Node.js, and CI
does not run Node.

```sh
bun install               # fresh install; bun.lock is generated on first run
make typecheck            # tsc --noEmit over src, tests, examples, scripts
make test                 # vitest suite
make lint                 # eslint flat config
make fmt                  # prettier
make bench                # micro-benchmark harness (scripts/bench.ts)
```

Everything you need to run the full gate is `make typecheck test lint fmt-check`.

## Where to start

- `src/graph/` — the DAG builder and the scheduler. The scheduler is the heart
  of the project; read `src/graph/scheduler.ts` before touching anything in
  `src/events/` or `src/checkpoint/`.
- `src/mcp/` — JSON-RPC protocol helpers and the tool registry that adapts MCP
  servers into schedulable capabilities.
- `docs/design.md` — the design decisions behind the event bus, checkpoint
  semantics, and backpressure. If a change contradicts it, update it.
- `tests/` — `tests/orchestration.integration.test.ts` is the closest thing to a
  spec: it exercises a full DAG end to end and must stay green.

## Pull request flow

1. Fork the repository and create a branch from `main`.
2. Make your change. Keep it focused; one logical change per PR.
3. Add or update tests. New behavior ships with tests or it does not ship.
4. Run the gate locally (`make typecheck test lint fmt-check`).
5. Open a PR against `main`. The CI matrix (lint, typecheck, test on
   `ubuntu-latest` and `macos-latest`, Bun 1.2.2 and 1.2.10) must pass.
6. The changelog entry belongs in `CHANGELOG.md` under `Unreleased`, not in the
   0.1.0 section.

## Code style

- **TypeScript, strict.** The project compiles with `strict`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax` and `noUnusedLocals`.
  Respect the tsconfig — it is the style guide.
- **Type-only imports** use `import type { ... }`.
- **Bun, not Node.** No `fs` over `Bun.file` where a Bun API exists, no Node-only
  packages in `dependencies`.
- **Async generators for streaming.** Anything that produces a sequence of
  events is an `AsyncGenerator`, so consumers get backpressure for free.
- **Errors are typed.** Throw subclasses of `AuroraError`; the `retryable` flag
  drives the scheduler retry policy.
- **No placeholder code.** No `TODO`, no `throw new Error("not implemented")`,
  no dead branches. If you are sketching, do it in a gist first.
- **Formatting** is enforced by Prettier with the repo defaults (2 spaces,
  single quotes off, trailing commas). `make fmt` before pushing.

## Commit conventions

Commits use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(graph): support task-level retry backoff override
fix(scheduler): stop decrementing dependency counts for skipped tasks
refactor(events): share the bounded queue between bus and stream helpers
docs(mcp): document streamable-HTTP transport options
test(checkpoint): assert atomic overwrite semantics
```

Allowed scopes: `graph`, `scheduler`, `events`, `stream`, `mcp`, `agents`,
`checkpoint`, `otel`, `config`, `docs`, `test`, `build`, `ci`.

## Releasing (maintainers)

1. Update `CHANGELOG.md` (move `Unreleased` to a dated section) and bump
   `package.json`.
2. Tag with `vX.Y.Z`; CI builds `dist/` and attaches it to the GitHub release.
3. Publish: `bun publish` (the `files` field gates what ships).

## Code of conduct

Contributions are governed by the Contributor Covenant, see
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Be excellent to one another.
