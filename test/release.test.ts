// The release (C28-F4-CL-5, F4 AC6): `.github/workflows/release.yml` publishes only from a `v*` tag, through npm trusted
// publishing (OIDC) with provenance and no token; the package holds only `dist/`, `README.md` and `package.json`; a publish
// outside that workflow is refused. The workflow is read as text (no YAML dependency): every step has a `name:`.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

// A job's text, and its step names in order, each with the text up to the next step.
type Job = "build" | "check" | "publish";
const jobText = (job: Job) => code.split(/^ {2}(?=[\w-]+:$)/m).find((t) => t.startsWith(`${job}:\n`)) ?? "";
function steps(job: Job): { name: string; body: string }[] {
  const parts = jobText(job).split(/\n {6}- name: /).slice(1);
  return parts.map((p) => ({ name: p.split("\n")[0]!.trim(), body: p }));
}
const step = (job: Job, name: string) => steps(job).find((s) => s.name === name)?.body ?? "";
/** A `run: |` step's own script, as the runner gives it to `bash -e`. */
const script = (body: string) => body.slice(body.indexOf("run: |\n") + 7).replace(/^ {10}/gm, "");

describe("release workflow", () => {
  it("runs only on a pushed v* tag", () => {
    const on = code.slice(code.indexOf("\non:"), code.indexOf("\npermissions:"));
    expect(on.trim()).toBe('on:\n  push:\n    tags: ["v*"]');
  });

  it("has id-token: write on the publish job and only contents: read at the top", () => {
    expect(code).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(jobText("publish")).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}id-token: write\n/);
    expect(code.match(/id-token:/g)).toHaveLength(1);
  });

  it("publishes the build job's tarball with --provenance and --access public", () => {
    expect(step("publish", "publish")).toMatch(/^ {8}run: npm publish \.\/release\/cli\.tgz --provenance --access public$/m);
  });

  it("names no npm token and sets no registry-url", () => {
    for (const file of readdirSync(workflows)) {
      const text = uncommented(readFileSync(new URL(file, workflows), "utf8"));
      expect(text, file).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|registry-url/);
    }
    expect(code).not.toMatch(/secrets\./);
  });

  it("orders the build job: the checks on the tag, then the tarball", () => {
    expect(steps("build").map((s) => s.name)).toEqual([
      "checkout",
      "tagged commit is on main",
      "node 22",
      "tag is the version",
      "install",
      "pack",
      "upload the tarball",
    ]);
    expect(step("build", "install")).toMatch(/^ {8}run: npm ci --ignore-scripts$/m);
    expect(jobText("build")).not.toContain("npm publish");
  });

  // C48-F7-CL-g1: on a runner of their own, so the linter's and the tests' packages cannot change the tarball's hash.
  it("runs the typecheck and the tests in a job that is not the one that makes the tarball", () => {
    expect(steps("check").map((s) => s.name)).toEqual(["checkout", "node 22", "install", "typecheck", "test"]);
    expect(jobText("build")).not.toMatch(/npm (test|run typecheck|run lint)/);
  });

  // Fails safely when the trusted publisher is not configured: the publish is the last step that can publish, after every
  // check and the dry run, and the step after it runs only on failure and says nothing was published.
  it("orders the publish job: the guard, the tarball's check, the dry run, the publish and the failure note", () => {
    expect(steps("publish").map((s) => s.name)).toEqual([
      "checkout",
      "release guard",
      "node 24",
      "npm 11.5.1 or later",
      "download the tarball",
      "tarball is the build job's",
      "publish dry run",
      "publish",
      "say what failed",
    ]);
    const last = steps("publish").at(-1)!;
    expect(last.body).toContain("if: failure()");
    expect(last.body).toContain("Nothing was published");
    expect(last.body).toContain("trusted publisher is not configured");
    expect(steps("publish").filter((s) => /npm publish(?!.* --dry-run)/.test(s.body)).map((s) => s.name)).toEqual(["publish"]);
  });

  it("installs and runs no package in the publish job", () => {
    expect(jobText("publish")).toContain("npm publish");
    expect(jobText("publish")).not.toMatch(/\b(npm (ci|i|install|run|test|exec|pack)|npx|node_modules)\b/);
  });

  // npm runs `prepublishOnly` only when it publishes a folder, so nothing else would run the guard.
  it("runs the release guard as its own step", () => {
    expect(step("publish", "release guard")).toMatch(/^ {8}run: node scripts\/release-guard\.mjs$/m);
  });

  it.each(["build", "check", "publish"] as const)("checks out without keeping the GitHub token (%s)", (job) => {
    expect(step(job, "checkout")).toContain("persist-credentials: false");
  });

  it("checks out all history, for the check that the commit is on main", () => {
    expect(step("build", "checkout")).toMatch(/^ {10}fetch-depth: 0$/m);
  });
});

// The two jobs' own scripts, run as the runner runs them (`bash -e`) on a throwaway package (C48-F7-CL-g1).
describe("the tarball between the jobs", () => {
  let dir: string;
  const bash = (body: string, env: Record<string, string>) => spawnSync("bash", ["-e", "-c", script(body)], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });
  /** The pack step, then the artifact's way to the folder the publish job downloads it into. */
  const pack = () => {
    const output = join(dir, "output");
    const run = bash(step("build", "pack"), { GITHUB_OUTPUT: output });
    expect(run.status, run.stderr).toBe(0);
    mkdirSync(join(dir, "release"));
    renameSync(join(dir, "cli.tgz"), join(dir, "release/cli.tgz"));
    return /^sha256=([0-9a-f]{64})\n$/.exec(readFileSync(output, "utf8"))?.[1] ?? "";
  };
  const check = (sha256: string) => bash(step("publish", "tarball is the build job's"), { SHA256: sha256 });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kliezer-pack-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@kliezer/fixture", version: "1.2.3", scripts: { build: "echo built > built.txt" } }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is built, packed as cli.tgz, and passes with the hash the build job gave", () => {
    const run = check(pack());
    expect(run.status, run.stderr).toBe(0);
    expect(spawnSync("tar", ["-tzf", "release/cli.tgz"], { cwd: dir, encoding: "utf8" }).stdout).toContain("package/built.txt");
  });

  it("is refused when it changed after the build, or when no hash came with it", () => {
    const sha256 = pack();
    expect(check("").status).not.toBe(0);
    appendFileSync(join(dir, "release/cli.tgz"), "x");
    expect(check(sha256).status).not.toBe(0);
  });

  it("goes from the pack step to the check by the job's output and one artifact", () => {
    expect(step("build", "pack")).toMatch(/^ {8}id: pack$/m);
    expect(jobText("build")).toContain("\n    outputs:\n      sha256: ${{ steps.pack.outputs.sha256 }}\n");
    expect(step("publish", "tarball is the build job's")).toContain("SHA256: ${{ needs.build.outputs.sha256 }}\n");
    expect(step("build", "upload the tarball")).toMatch(/\n {10}name: cli\n {10}path: cli\.tgz\n {10}if-no-files-found: error\n*$/);
  });

  // npm reads an `.npmrc` (the registry, a proxy) in the folder it runs in, and only cli.tgz is checked in the artifact.
  it("is downloaded into a folder of its own, where the publish job neither runs npm nor reads anything else", () => {
    expect(step("publish", "download the tarball")).toMatch(/\n {10}name: cli\n {10}path: release\n?$/);
    // Before v7 the action's unzip lets a name with `..` in its middle out of `path`.
    const version = /uses: actions\/download-artifact@[0-9a-f]{40} # v(\d+)\./.exec(step("publish", "download the tarball"))?.[1];
    expect(Number(version)).toBeGreaterThanOrEqual(7);
    expect(jobText("publish")).not.toMatch(/working-directory|\bcd\b|--prefix/);
    const uses = jobText("publish").match(/[^\s"]*cli\.tgz/g);
    expect(uses?.filter((p) => !/^(\.\/)?release\/cli\.tgz$/.test(p))).toEqual(["::error::cli.tgz"]);
  });
});

// The step's own script, run as the runner runs it (`bash -e`) in a throwaway clone (C39-F8-CL-g207).
describe("tagged commit is on main", () => {
  const onMain = script(step("build", "tagged commit is on main"));
  let dir: string;
  let clone: string;
  const git = (cwd: string, ...args: string[]) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };
  const check = () => spawnSync("bash", ["-e", "-c", onMain], { cwd: clone, encoding: "utf8" });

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
