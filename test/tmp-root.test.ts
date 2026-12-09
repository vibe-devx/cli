// One temp root per run (vitest.global-setup.ts): inside a test, os.tmpdir() is the run's `kliezer-run-*` folder, so a
// test that dies before its own cleanup leaves nothing in the system temp folder.
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import setup from "../vitest.global-setup.js";

describe("temp root", () => {
  it("os.tmpdir() is the run's kliezer-run-* folder", () => {
    expect(basename(tmpdir())).toMatch(/^kliezer-run-/);
  });

  it("a test's mkdtemp lands under it", () => {
    const dir = mkdtempSync(join(tmpdir(), "kliezer-tmp-root-"));
    expect(dirname(dir)).toBe(tmpdir());
  });

  it("the setup points TMPDIR at a fresh folder and its teardown removes it with what a test left there", () => {
    const before = process.env.TMPDIR;
    try {
      const teardown = setup();
      const root = process.env.TMPDIR!;
      expect(basename(root)).toMatch(/^kliezer-run-/);
      expect(root).not.toBe(before);
      const left = mkdtempSync(join(tmpdir(), "kliezer-left-"));
      writeFileSync(join(left, "f"), "x");
      teardown();
      expect(existsSync(root)).toBe(false);
    } finally {
      process.env.TMPDIR = before;
    }
  });
});
