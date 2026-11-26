---
summary: CLI layout — the @kliezer/cli package and its kliezer bin (src/index.ts, built to dist/), the slices commands will land in, and the tests and CI (ci, risk-review) that hold it
covers: [package.json, package-lock.json, tsconfig.json, tsconfig.build.json, src/, test/, .github/workflows/ci.yml, .github/workflows/risk-review.yml, .github/risk-paths.json, .cursor/BUGBOT.md]
updated: 2026-11-26
---
# CLI architecture

The npm package `@kliezer/cli` (hub C28 D9): a builder (person) signs in with an API key and works on their apps over the
platform's public API, `/api/v1` (C28 D4, the credential-only mount). It stays `private: true` until the release task
(C28-F4-CL-5).

## Shape

- `src/index.ts` is the `kliezer` bin (`package.json` `bin`, built by `tsc -p tsconfig.build.json` to `dist/index.js`, with
  a `#!/usr/bin/env node` line). With no argument, `--version` or `-v` it prints the package version, read from
  `package.json` beside `dist/`; any other argument is an unknown command (stderr, exit 1) until the commands land.
- Commands to come, one per file in `src/commands/<command>.ts`: `login`, `logout`, `whoami`, `projects`, `pull`, `push`,
  `dev`. The HTTP client goes in `src/client.ts`, the stored key in `src/credentials.ts`, and the SDK `@kliezer/cli/sdk` in
  `src/sdk.ts`, generated from the pinned `contracts/public-api.json`.
- Node 20 or later at run time (`engines`); development and the tests use Node 22 (Vitest 5).

## Tests and CI

- `test/index.test.ts` runs the built bin as npm links it (`npm test` builds first) and asserts the version, the
  unknown-command refusal and the shebang.
- `.github/workflows/ci.yml`: one job `ci` (typecheck, test on Node 22, then the built bin on Node 20) on PRs, main pushes,
  a nightly and manual runs; no label events.
- `.github/workflows/risk-review.yml` calls the hub's reusable gate (secret `HUB_READ_TOKEN`); a PR changing a path in
  `.github/risk-paths.json` stays red until the lead adds `lead-reviewed` for its head. Required checks on `main`: `ci` and
  `risk-review / risk-review` (branch protection is the PO's setting).
