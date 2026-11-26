import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
  bin: Record<string, string>;
};

// Runs the built bin as npm links it (`pretest` builds `dist/`).
function kliezer(...args: string[]) {
  const bin = pkg.bin.kliezer;
  if (!bin) throw new Error("package.json has no bin.kliezer");
  return spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8" });
}

describe("kliezer bin", () => {
  it("prints the package version", () => {
    for (const args of [[], ["--version"], ["-v"]]) {
      const run = kliezer(...args);
      expect(run.status).toBe(0);
      expect(run.stdout).toBe(`${pkg.version}\n`);
      expect(run.stderr).toBe("");
    }
  });

  it("refuses an unknown command", () => {
    const run = kliezer("nope");
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("unknown command 'nope'");
  });

  it("starts with a node shebang", () => {
    expect(readFileSync(new URL(`../${pkg.bin.kliezer}`, import.meta.url), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });
});
