// One temp root per run (vitest.global-setup.ts): inside a test, os.tmpdir() is the run's `kliezer-run-*` folder, so a
// test that dies before its own cleanup leaves nothing in the system temp folder.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

describe("temp root", () => {
  it("os.tmpdir() is the run's kliezer-run-* folder", () => {
    expect(basename(tmpdir())).toMatch(/^kliezer-run-/);
  });

  it("a test's mkdtemp lands under it", () => {
    const dir = mkdtempSync(join(tmpdir(), "kliezer-tmp-root-"));
    expect(dirname(dir)).toBe(tmpdir());
  });
});
