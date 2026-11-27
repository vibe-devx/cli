// `prepublishOnly` (C28-F4-CL-5): `npm publish` runs only in the release workflow on a `v*` tag. `private: true` used to
// stop a publish by hand; this keeps that once the package can be published (AGENTS.md: no publish by hand).
const ref = process.env.GITHUB_WORKFLOW_REF ?? "";
const ok =
  process.env.GITHUB_ACTIONS === "true" && /^vibe-devx\/cli\/\.github\/workflows\/release\.yml@refs\/tags\/v/.test(ref);
if (!ok) {
  process.stderr.write("kliezer: publish only from the release workflow on a v* tag (.github/workflows/release.yml)\n");
  process.exit(1);
}
