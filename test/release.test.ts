// The release (C28-F4-CL-5, F4 AC6): `.github/workflows/release.yml` publishes only from a `v*` tag, through npm trusted
// publishing (OIDC) with provenance and no token; the package holds only `dist/`, `README.md` and `package.json`; a publish
// outside that workflow is refused. The workflow is read as text (no YAML dependency): every step has a `name:`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflows = new URL("../.github/workflows/", import.meta.url);
const release = readFileSync(new URL("release.yml", workflows), "utf8");
// Comments are dropped so a word in one does not pass or fail a check.
const uncommented = (text: string) =>
  text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
const code = uncommented(release);
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, unknown>;

// The step names in order, each with the text up to the next step.
function steps(): { name: string; body: string }[] {
  const parts = code.split(/\n {6}- name: /).slice(1);
  return parts.map((p) => ({ name: p.split("\n")[0]!.trim(), body: p }));
}

describe("release workflow", () => {
  it("runs only on a pushed v* tag", () => {
    const on = code.slice(code.indexOf("\non:"), code.indexOf("\npermissions:"));
    expect(on.trim()).toBe('on:\n  push:\n    tags: ["v*"]');
  });

  it("has id-token: write on the job and only contents: read at the top", () => {
    expect(code).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(code).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}id-token: write\n/);
    expect(code.match(/id-token:/g)).toHaveLength(1);
  });

  it("publishes with --provenance and --access public", () => {
    const publish = steps().find((s) => s.name === "publish");
    expect(publish?.body).toMatch(/^ {8}run: npm publish --provenance --access public$/m);
  });

  it("names no npm token and sets no registry-url", () => {
    for (const file of readdirSync(workflows)) {
      const text = uncommented(readFileSync(new URL(file, workflows), "utf8"));
      expect(text, file).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|registry-url/);
    }
    expect(code).not.toMatch(/secrets\./);
  });

  // Fails safely when the trusted publisher is not configured: the publish is the last step that can publish, after every
  // check and the dry run, and the step after it runs only on failure and says nothing was published.
  it("orders the checks, the dry run, the publish and the failure note", () => {
    const names = steps().map((s) => s.name);
    expect(names).toEqual([
      "checkout",
      "tagged commit is on main",
      "node 22",
      "install",
      "typecheck",
      "test",
      "tag is the version",
      "node 24",
      "npm 11.5.1 or later",
      "publish dry run",
      "publish",
      "say what failed",
    ]);
    const last = steps().at(-1)!;
    expect(last.body).toContain("if: failure()");
    expect(last.body).toContain("Nothing was published");
    expect(last.body).toContain("trusted publisher is not configured");
    expect(steps().filter((s) => /npm publish(?! --dry-run)/.test(s.body)).map((s) => s.name)).toEqual(["publish"]);
  });

  it("checks out without keeping the GitHub token", () => {
    expect(steps()[0]!.body).toContain("persist-credentials: false");
  });

  it("checks out all history, for the check that the commit is on main", () => {
    expect(steps()[0]!.body).toMatch(/^ {10}fetch-depth: 0$/m);
  });
});

// The step's own script, run as the runner runs it (`bash -e`) in a throwaway clone (C39-F8-CL-g207).
describe("tagged commit is on main", () => {
  const body = steps().find((s) => s.name === "tagged commit is on main")!.body;
  const script = body.slice(body.indexOf("run: |\n") + 7).replace(/^ {10}/gm, "");
  let dir: string;
  let clone: string;
  const git = (cwd: string, ...args: string[]) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };
  const check = () => spawnSync("bash", ["-e", "-c", script], { cwd: clone, encoding: "utf8" });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kliezer-release-"));
    const origin = join(dir, "origin");
    clone = join(dir, "clone");
    git(dir, "init", "-q", "-b", "main", origin);
    git(origin, "commit", "-q", "--allow-empty", "-m", "released");
    git(origin, "tag", "v1.0.0");
    git(origin, "commit", "-q", "--allow-empty", "-m", "later on main");
    git(origin, "checkout", "-q", "-b", "unmerged");
    git(origin, "commit", "-q", "--allow-empty", "-m", "unmerged");
    git(origin, "tag", "v6.6.6");
    git(dir, "clone", "-q", origin, clone);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("passes a commit on main, also when main has moved on", () => {
    git(clone, "checkout", "-q", "v1.0.0");
    const run = check();
    expect(run.status, run.stderr).toBe(0);
  });

  it("refuses an unmerged commit", () => {
    git(clone, "checkout", "-q", "v6.6.6");
    const run = check();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("::error::The tagged commit is not on main");
  });

  it("refuses an unmerged commit when a tag is named origin/main", () => {
    git(clone, "checkout", "-q", "v6.6.6");
    git(clone, "tag", "origin/main");
    expect(check().status).toBe(1);
  });

  it("refuses when the fetch fails, even for a commit on the main it already has", () => {
    git(clone, "checkout", "-q", "v1.0.0");
    git(clone, "remote", "set-url", "origin", join(dir, "gone"));
    const run = check();
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("gone");
  });
});

describe("package", () => {
  it("is publishable and names its repository for provenance", () => {
    expect(pkg.private).toBeUndefined();
    expect(pkg.repository).toEqual({ type: "git", url: "git+https://github.com/vibe-devx/cli.git" });
    expect((pkg.scripts as Record<string, string>).prepublishOnly).toBe("node scripts/release-guard.mjs");
  });

  // The same file list `npm publish` uses (`npm publish --dry-run` runs in the release workflow); offline.
  it("packs only dist/, README.md and package.json", () => {
    const run = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const files = (JSON.parse(run.stdout) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path);
    expect(files.filter((f) => !f.startsWith("dist/") && f !== "README.md" && f !== "package.json")).toEqual([]);
    expect(files).toEqual(expect.arrayContaining(["README.md", "package.json", "dist/index.js", "dist/sdk.js", "dist/sdk.d.ts"]));
  });
});

describe("release guard (prepublishOnly)", () => {
  const guard = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["scripts/release-guard.mjs"], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
    });

  it("allows the release workflow on a v* tag", () => {
    const run = guard({
      GITHUB_ACTIONS: "true",
      GITHUB_WORKFLOW_REF: "vibe-devx/cli/.github/workflows/release.yml@refs/tags/v0.1.0",
    });
    expect(run.status).toBe(0);
  });

  it.each([
    ["a laptop", {}],
    ["another workflow", { GITHUB_ACTIONS: "true", GITHUB_WORKFLOW_REF: "vibe-devx/cli/.github/workflows/ci.yml@refs/tags/v0.1.0" }],
    ["a branch", { GITHUB_ACTIONS: "true", GITHUB_WORKFLOW_REF: "vibe-devx/cli/.github/workflows/release.yml@refs/heads/main" }],
    ["a fork", { GITHUB_ACTIONS: "true", GITHUB_WORKFLOW_REF: "someone/cli/.github/workflows/release.yml@refs/tags/v0.1.0" }],
    ["no Actions flag", { GITHUB_WORKFLOW_REF: "vibe-devx/cli/.github/workflows/release.yml@refs/tags/v0.1.0" }],
  ])("refuses %s", (_, env) => {
    const run = guard(env as Record<string, string>);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("publish only from the release workflow");
  });
});
