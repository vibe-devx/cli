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
    expect(files).toEqual(expect.arrayContaining(["ci.yml", "release.yml", "risk-review-gate.yml", "risk-review.yml"]));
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
