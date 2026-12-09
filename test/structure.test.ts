// The repo's structure rules:
//   1. one command per file in `src/commands/`, and a command imports no other command; shared pieces live beside the
//      client in `src/` (`.cursor/BUGBOT.md` § Structure, AGENTS.md § Slices);
//   2. no file in `src/` or `scripts/` passes its line budget in `.hotspots.json` (budgets only go down); a budget for a
//      file that is gone fails too (hub C39-F5-CL-g69, admin's shape).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const rootDir = fileURLToPath(root);
const dir = new URL("src/commands/", root);
const commands = readdirSync(dir).filter((f) => f.endsWith(".ts"));

describe("structure", () => {
  it.each(commands)("src/commands/%s imports no other command", (file) => {
    const text = readFileSync(new URL(file, dir), "utf8");
    const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]!);
    // Resolved from this file: any import landing in src/commands/ (`./pull.js`, `../commands/pull.js`) is another command.
    const commandsDir = new URL(".", new URL(file, dir)).href;
    expect(specs.filter((s) => new URL(s, new URL(file, dir)).href.startsWith(commandsDir))).toEqual([]);
  });
});

// ---- line budgets ---------------------------------------------------------------------------------------------------

interface Hotspots {
  default: number;
  budgets: Record<string, number>;
}

const lineCount = (text: string) => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

/** Every file under the given repo-relative folders, keyed by its repo-relative path. */
function sizes(folders: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const folder of folders) {
    for (const e of readdirSync(join(rootDir, folder), { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = join(e.parentPath, e.name);
      out[relative(rootDir, file).split(sep).join("/")] = lineCount(readFileSync(file, "utf8"));
    }
  }
  return out;
}

/** Violations: a file over its budget (a file not listed gets `default`), or a budget for a file that is gone. */
export function checkBudgets(sizes: Record<string, number>, hotspots: Hotspots): string[] {
  const out: string[] = [];
  for (const [path, lines] of Object.entries(sizes)) {
    const budget = hotspots.budgets[path] ?? hotspots.default;
    if (lines > budget) out.push(`${path} has ${lines} lines, over its budget of ${budget}${path in hotspots.budgets ? "" : " (the default; list it in .hotspots.json only with the lead's review)"}`);
  }
  for (const path of Object.keys(hotspots.budgets)) if (!(path in sizes)) out.push(`.hotspots.json budgets ${path}, which no longer exists: remove the line`);
  return out;
}

describe("line budgets (.hotspots.json)", () => {
  const hotspots: Hotspots = JSON.parse(readFileSync(new URL(".hotspots.json", root), "utf8"));

  it("every file in src/ and scripts/ is within its budget", () => {
    const s = sizes(["src", "scripts"]);
    expect(Object.keys(s)).toContain("src/commands/pull.ts");
    expect(Object.keys(s)).toContain("scripts/pin.mjs");
    expect(checkBudgets(s, hotspots)).toEqual([]);
  });

  it("seeds the files that were over the default when it was written", () => {
    expect(hotspots.default).toBe(200);
    for (const p of ["src/client.ts", "src/tree.ts", "src/sdk.ts", "scripts/pin.mjs"]) expect(hotspots.budgets[p], p).toBeGreaterThan(hotspots.default);
  });

  it("fails a file over its budget, a new file over the default, and a budget for a removed file", () => {
    const h: Hotspots = { default: 100, budgets: { "a.ts": 50, "gone.ts": 10 } };
    expect(checkBudgets({ "a.ts": 51, "new.ts": 101, "ok.ts": 100, "b.ts": 50 }, h)).toEqual([
      "a.ts has 51 lines, over its budget of 50",
      "new.ts has 101 lines, over its budget of 100 (the default; list it in .hotspots.json only with the lead's review)",
      ".hotspots.json budgets gone.ts, which no longer exists: remove the line",
    ]);
  });
});
