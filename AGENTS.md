# AGENTS.md

The KliEzer command line, npm package `@kliezer/cli` with the bin `kli` (alias `kliezer`) (hub C28 D9): a builder (person) signs in with
an API key and lists, pulls, pushes and runs their apps locally over the platform's public API (`/api/v1`, hub
`kb/architecture/contracts.md`). TypeScript, ES modules, built with `tsc` to `dist/`; Vitest. Layout:
`docs/kb/architecture.md`.

<!-- coding-standard:start -->

- Match the file you are in: its names, quotes and layout. Change only the lines your task needs.
- One statement per line. A file at its line budget is split, never packed.
- In a test, wait for the state you assert (`vi.waitFor`, `expect.poll`, a fake clock), never for a number of milliseconds.
- A fix starts with a test that fails without it.
- A comment says why, never what. An empty `catch` says why ignoring is safe.
- No `any` in new code: take `unknown` and narrow it. Parse outside input at the edge; inside, trust the types.
- Build only what the task asks: no abstraction for one caller, no option nobody asked for.

<!-- coding-standard:end -->

- Checks before a PR: `npm run typecheck && npm test` (`npm test` builds `dist/` first and runs the built bin). CI runs
  them in one job, `ci`, on Node 22, then the built bin on Node 20, the `engines` floor: use no Node API newer than 20.
- **Line budgets:** a file in `src/` or `scripts/` stays within its budget in `.hotspots.json` (`test/structure.test.ts`);
  budgets only go down, and raising one needs the lead's review. Tests write temp files under `tmpdir()`: one
  `kliezer-run-*` folder per run, removed at its end (`vitest.global-setup.ts`).
- **Gates** (`.github/workflows/risk-review.yml`): a PR that changes a path in `.github/risk-paths.json` is labelled `risk`
  and stays red until the lead adds `lead-reviewed` for its head. Required checks: `ci` and `risk-review / risk-review`.
  Label events run `risk-review.yml` only; `ci.yml` lists none.
- **Slices:** one command per file in `src/commands/<command>.ts`; the HTTP client in `src/client.ts`; the stored key in
  `src/credentials.ts`; the typed SDK in `src/sdk.ts`, generated from the pinned `contracts/public-api.json`, never
  edited by hand; tests in `test/`. A command imports no other command; shared pieces are helpers beside the client in
  `src/` (`test/structure.test.ts`). Register a new command in `src/index.ts` (`commands` and `USAGE`).
- **The key is a secret.** It is never printed, logged, put in a URL or sent to any host but the API's. It is stored only
  in `~/.config/kliezer/credentials.json` with mode 0600, or read from `KLIEZER_API_KEY`.
- **No publish by hand.** Releases go only from a `v*` tag through `.github/workflows/release.yml`, npm trusted
  publishing (OIDC) with provenance; no npm token lives in the repo or its secrets. `prepublishOnly`
  (`scripts/release-guard.mjs`) refuses a publish anywhere else (C28-F4-CL-5).
- A test must not compare a literal date with the real clock: fake the clock or pass `now`. A test never calls a live API.
- KB: read only the docs named in your task brief (or `docs/kb/architecture.md`); open `docs/kb/INDEX.md` only to find a
  doc the brief does not name. Update docs whose frontmatter `covers` include paths you changed.
- Words: "builders" are the platform's customers who make apps; "end users" use generated apps (hub
  `kb/product/glossary.md`).
