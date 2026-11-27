// The repo's structure rule (`.cursor/BUGBOT.md` § Structure, AGENTS.md § Slices): one command per file in
// `src/commands/`, and a command imports no other command; shared pieces live beside the client in `src/`.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../src/commands/", import.meta.url);
const commands = readdirSync(dir).filter((f) => f.endsWith(".ts"));

describe("structure", () => {
  it.each(commands)("src/commands/%s imports no other command", (file) => {
    const text = readFileSync(new URL(file, dir), "utf8");
    const local = [...text.matchAll(/from\s+["'](\.\/[^"']+)["']/g)].map((m) => m[1]);
    expect(local).toEqual([]);
  });
});
