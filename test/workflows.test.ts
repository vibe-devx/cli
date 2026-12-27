// Every third-party action in `.github/workflows/` is pinned to a full commit SHA (hub C39-F2-CL-1, AC12): a tag such as
// `@v4` can be moved to other code by whoever controls the action's repo. Local actions (`./…`) and first-party
// `vibe-devx/*` references may stay on a branch.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../.github/workflows/", import.meta.url);

/**
 * The `uses` references in a workflow that are not pinned to a commit SHA. A `uses` key is found in block style
 * (`- uses: x`), with a quoted key (`"uses": x`) and inside a flow mapping (`{ uses: x }`); a line whose first
 * non-blank character is `#` is a comment and skipped.
 */
function unpinned(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    for (const m of line.matchAll(/(?:^|[\s{,-])["']?uses["']?\s*:\s*["']?([^\s"'#,}]+)/g)) {
      const ref = m[1]!;
      if (ref.startsWith("./") || ref.startsWith("vibe-devx/")) continue;
      if (!/@[0-9a-f]{40}$/.test(ref)) out.push(ref);
    }
  }
  return out;
}

const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

describe("workflow actions are pinned to a commit SHA", () => {
  it("finds the workflow files", () => {
    expect(files).toEqual(expect.arrayContaining(["ci.yml", "fixtures-check.yml", "release.yml", "risk-review-gate.yml", "risk-review.yml"]));
  });

  it.each(files)(".github/workflows/%s pins every third-party action", (file) => {
    expect(unpinned(readFileSync(new URL(file, dir), "utf8"))).toEqual([]);
  });

  it("fails a tag, a branch, a short SHA, a quoted ref and a docker image", () => {
    const fixture = [
      "steps:",
      "  - uses: actions/checkout@v4",
      "    uses: actions/setup-node@main",
      "  - uses: actions/cache@0057852",
      '  - uses: "actions/upload-artifact@v4"',
      "  - uses: docker://alpine:3",
      "  - { uses: actions/github-script@v7 }",
      '  - "uses": actions/download-artifact@v4',
      "  - { name: x, 'uses': actions/labeler@v5 }",
    ].join("\n");
    expect(unpinned(fixture)).toEqual([
      "actions/checkout@v4",
      "actions/setup-node@main",
      "actions/cache@0057852",
      "actions/upload-artifact@v4",
      "docker://alpine:3",
      "actions/github-script@v7",
      "actions/download-artifact@v4",
      "actions/labeler@v5",
    ]);
  });

  it("passes a SHA pin, local and vibe-devx actions, and a ref in a comment", () => {
    const fixture = [
      "steps:",
      "  - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0",
      "    uses: ./.github/workflows/risk-review-gate.yml",
      "    uses: vibe-devx/apps/.github/workflows/risk-review.yml@main",
      "# uses: actions/checkout@v4",
      "  - { uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 }",
    ].join("\n");
    expect(unpinned(fixture)).toEqual([]);
  });
});

// C39-F5-CL-g60: the nightly fixtures-check holds a token (FIXTURES_DISPATCH_TOKEN, contents: read on the platform). No
// PR may reach it, and whatever ref a dispatch names, the job runs main's script and reads none of the dispatch inputs.
describe("fixtures-check.yml keeps its token on main", () => {
  const text = readFileSync(new URL("fixtures-check.yml", dir), "utf8");
  const on = text.slice(text.indexOf("\non:"), text.indexOf("\npermissions:"));

  it("is triggered only by a dispatch and the schedule", () => {
    expect(on).toMatch(/^ {2}workflow_dispatch:/m);
    expect(on).toMatch(/^ {2}schedule:/m);
    expect(on).not.toMatch(/pull_request|push:|workflow_run|issue_comment/);
  });

  it("checks out main, takes the token from the main-only `fixtures` environment, and reads no input", () => {
    expect(text).toMatch(/actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+ref: main\n/);
    expect(text).toMatch(/^ {4}environment: fixtures$/m);
    expect(text).toContain("PIN_TOKEN: ${{ secrets.FIXTURES_DISPATCH_TOKEN }}");
    expect(text).not.toMatch(/\$\{\{\s*(github\.event\.)?inputs\./);
    expect(text).not.toMatch(/github\.event\.(client_payload|head_commit|pull_request)/);
    expect(text).toContain("node scripts/pin.mjs --check \"https://api.github.com/repos/vibe-devx/platform/contents/contracts/fixtures/v1/public-api.json?ref=main\"");
  });
});

// C48-F7-CL-2: a release waits for an approval on GitHub. The reviewer and the rules are the `npm` environment's settings,
// outside the repo; the workflow's part is that the one job that can publish names it. C48-F7-CL-g1: that job is not the one
// that installs and runs the development packages.
describe("release.yml waits for the npm environment's approval", () => {
  const text = readFileSync(new URL("release.yml", dir), "utf8");
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  const [build, check, publish] = jobs.split(/^ {2}[\w-]+:$/m).slice(1);

  it("has a build job, a check job, and a publish job that needs both", () => {
    expect(jobs.match(/^ {2}[\w-]+:$/gm)).toEqual(["  build:", "  check:", "  publish:"]);
    // Not beside the build: that one first refuses a tag that is not on main, before any package is installed.
    expect(check).toMatch(/^ {4}needs: build$/m);
    expect(publish).toMatch(/^ {4}needs: \[build, check\]$/m);
  });

  it("gives `environment: npm` and the right to publish to the publish job only", () => {
    expect(publish!.match(/^\s*environment:.*$/gm)).toEqual(["    environment: npm"]);
    expect(publish).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}id-token: write\n {4}steps:$/m);
    expect(build! + check!).not.toMatch(/^\s*environment:/m);
    expect(build).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}outputs:$/m);
    expect(check).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}steps:$/m);
    expect(text.match(/^\s*id-token:.*$/gm)).toHaveLength(1);
  });

  it("names that environment in the publisher setting a failed run says to check", () => {
    expect(text).toContain("(organization vibe-devx, repository cli, workflow release.yml, environment npm)");
    expect(text).not.toContain("no environment");
  });
});

// C48-F7-CL-g1 (audit X-SUPPLY-07): what decides which packages a build installs, and the review bot's own instructions, wait
// for the lead's review like the code that handles the key.
it("the package files, Renovate's rules and the review bot's instructions are risk paths", () => {
  const { paths } = JSON.parse(readFileSync(new URL("../risk-paths.json", dir), "utf8")) as { paths: string[] };
  expect(paths).toEqual(expect.arrayContaining(["package.json", "package-lock.json", "renovate.json", ".cursor/", ".github/", "src/template-owned.ts"]));
});
