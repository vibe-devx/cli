// The repo's structure rule (`.cursor/BUGBOT.md` § Structure, AGENTS.md § Slices): one command per file in
// `src/commands/`, and a command imports no other command; shared pieces live beside the client in `src/`.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../src/commands/", import.meta.url);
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
