# CLI (`vibe-devx/cli`) — PR Review Rules

Read [AGENTS.md](../AGENTS.md) and [docs/kb/architecture.md](../docs/kb/architecture.md) first.
Cross-repo hub KB and cycle task specs live in `vibe-devx/apps` (`gh api -H 'Accept: application/vnd.github.raw' repos/vibe-devx/apps/contents/kb/architecture/contracts.md`, or review from `AGENTS.md` and `docs/kb/` when offline).

## Blocking invariants

1. **The API key never leaks (`src/credentials.ts`, `src/client.ts`, `src/commands/`):**
   - The key is never written to stdout, stderr, a log, an error message or a URL; it goes only in the `Authorization` header and only to the API host the builder signed in to (a redirect to another host drops it).
   - It is stored only in `~/.config/kliezer/credentials.json`, created with mode 0600 (never widened by a later write), or read from `KLIEZER_API_KEY`.

2. **Only the public API (`src/client.ts`):**
   - The CLI calls the platform's credential-only mount `/api/v1` (hub `kb/architecture/contracts.md`), never a session route or the runtime's database. Data the API does not expose is a platform contract change, not a shortcut here.
   - The SDK in `src/sdk.ts` is generated from the pinned `contracts/public-api.json`; never edit it by hand.

3. **Structure:**
   - One command per file in `src/commands/<command>.ts`; a command imports no other command (shared pieces go to `src/client.ts` or a helper beside it).
   - Label events (`labeled`/`unlabeled`) only in `.github/workflows/risk-review.yml`; `ci.yml` lists none.

4. **Release (`.github/workflows/`, `package.json`):**
   - No npm token in the repo, a workflow or its secrets; a release publishes from a `v*` tag with trusted publishing (OIDC) and provenance only (`release.yml`; `test/release.test.ts` holds it), and `prepublishOnly` keeps refusing a publish outside that workflow.
   - Code runs on Node 20 (the `engines` floor): no newer Node API.

5. **Tests:** no test calls a live API or reads the real `~/.config`; a test must not compare a literal date with the real clock.

6. **Docs:** when changing code covered by a doc in `docs/kb/`, update that doc and bump its `updated: YYYY-MM-DD` frontmatter.
