// The pinned contract (C28-F4-CL-2; hub C28 F4 AC5): `src/sdk.ts` is generated from `contracts/public-api.json`, and its
// `CONTRACT_SHA256` is the document's hash, so changing the document without re-pinning fails here.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTRACT_SHA256 } from "../src/sdk.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pin = (...args: string[]) => spawnSync(process.execPath, [join(root, "scripts/pin.mjs"), ...args], { encoding: "utf8" });

function copyRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "kliezer-pin-"));
  cpSync(join(root, "contracts"), join(dir, "contracts"), { recursive: true });
  cpSync(join(root, "src/sdk.ts"), join(dir, "src/sdk.ts"));
  return dir;
}

describe("the pin", () => {
  it("CONTRACT_SHA256 is the pinned document's hash", () => {
    const text = readFileSync(join(root, "contracts/public-api.json"), "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(CONTRACT_SHA256);
  });

  it("src/sdk.ts is exactly what pin.mjs generates from the pinned document (no hand edits)", () => {
    const run = pin("--verify");
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("fails when the document changes until it is re-pinned", () => {
    const dir = copyRoot();
    try {
      const file = join(dir, "contracts/public-api.json");
      const doc = JSON.parse(readFileSync(file, "utf8"));
      doc.components.schemas.Project.properties.extra = { type: "string" };
      writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
      const stale = pin("--verify", "--root", dir);
      expect(stale.status).toBe(1);
      expect(stale.stderr).toContain("src/sdk.ts is not generated from contracts/public-api.json");

      const repin = pin("--root", dir, file);
      expect(repin.status).toBe(0);
      expect(pin("--verify", "--root", dir).status).toBe(0);
      expect(readFileSync(join(dir, "src/sdk.ts"), "utf8")).toContain("extra?: string;");
      expect(readFileSync(join(dir, "src/sdk.ts"), "utf8")).not.toContain(CONTRACT_SHA256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--check compares a source (the platform's fixture or a server's openapi.json) with the pin", () => {
    const dir = copyRoot();
    try {
      const source = join(dir, "source.json");
      const doc = JSON.parse(readFileSync(join(root, "contracts/public-api.json"), "utf8"));
      writeFileSync(source, JSON.stringify(doc)); // the same document, other whitespace
      expect(pin("--check", source).status).toBe(0);
      doc.paths["/me"].get.summary = "changed";
      writeFileSync(source, JSON.stringify(doc));
      const changed = pin("--check", source);
      expect(changed.status).toBe(1);
      expect(changed.stderr).toContain("differs from the pin");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C28-F4-CL-3: the pin has the two push routes, the push taking its gzip body as bytes", () => {
    const sdk = readFileSync(join(root, "src/sdk.ts"), "utf8");
    expect(sdk).toContain('push: (params: { id: string; base: string; idempotencyKey?: string }, body: Uint8Array): Promise<PushOperation>');
    expect(sdk).toContain('contentType: "application/gzip", body');
    expect(sdk).toContain("getPush: (params: { id: string; operation: string }): Promise<Push>");
  });

  it("names a schema that shadows a global with a Body suffix", () => {
    expect(readFileSync(join(root, "src/sdk.ts"), "utf8")).toMatch(/^export type ErrorBody = /m);
    expect(readFileSync(join(root, "src/sdk.ts"), "utf8")).not.toMatch(/^export type Error = /m);
  });
});
