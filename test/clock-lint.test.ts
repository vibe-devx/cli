// The hub's timing rule over this repo's test files: no literal date against the real clock, no fixed sleep.
// The rule is standards/clock-lint.mjs, an unchanged copy of the hub's; only the files it reads are chosen here.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clockLint, listedSleeps, sleepLint } from "../standards/clock-lint.mjs";

const root = new URL("../", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), "utf8");
const listed = listedSleeps(read("test/fixed-sleeps.list"));

const files = readdirSync(new URL("test/", root), { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => `test/${f}`)
  .filter((f) => f !== "test/clock-lint.test.ts"); // holds the fixtures of the rule itself

/** What either rule says about one file, each line under its name. */
function failures(file: string, source: string): string[] {
  return [clockLint(source), sleepLint(file, source, listed)].flatMap((why) => (why ? [`${file}: ${why}`] : []));
}

describe("clock lint", () => {
  it("every test file passes", () => {
    expect(files).toContain("test/push.test.ts");
    expect(files.flatMap((f) => failures(f, read(f)))).toEqual([]);
  });

  it("fails a new file with a fixed sleep", () => {
    const source = "await new Promise((r) => setTimeout(r, 50));";
    expect(failures("test/new.test.ts", source)).toEqual([expect.stringMatching(/^test\/new\.test\.ts: waits a fixed number/)]);
  });

  it("fails a new file with a literal date against the real clock", () => {
    const source = 'const at = "2026-10-21T10:00:00Z"; expect(Date.now() - Date.parse(at)).toBeLessThan(1);';
    expect(failures("test/new.test.ts", source)).toEqual([expect.stringMatching(/^test\/new\.test\.ts: has a literal date/)]);
  });
});
