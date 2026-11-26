// The stored key (C28-F4-CL-2; hub C28 F4 AC1 and its credential abuse cases). Every test uses a temp directory as the
// config directory, never the real `~/.config`.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  credentialsPath,
  CredentialsError,
  keyPrefix,
  loadCredentials,
  removeCredentials,
  resolveCredentials,
  saveCredentials,
} from "../src/credentials.js";
import { KEY } from "./fake-api.js";

const posix = process.platform !== "win32";
const root = (process.getuid?.() ?? 1) === 0;
let tmp: string;
let dir: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kliezer-cred-"));
  dir = join(tmp, "home", ".config", "kliezer");
});
afterEach(() => {
  chmodSync(tmp, 0o700);
  rmSync(tmp, { recursive: true, force: true });
});

describe("saveCredentials", () => {
  it("creates the missing config directory (0700) and the file with mode 0600, holding the host and key", () => {
    saveCredentials(dir, { host: "https://app.kliezer.com/", key: KEY });
    const file = credentialsPath(dir);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ host: "https://app.kliezer.com", key: KEY });
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    expect(readdirSync(dir)).toEqual(["credentials.json"]); // no temp file left behind
  });

  it("replaces a world-readable file with a 0600 one", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(credentialsPath(dir), "{}", { mode: 0o644 });
    saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY });
    if (posix) expect(statSync(credentialsPath(dir)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(!posix)("refuses a symlink planted at the file's path and writes nothing through it", () => {
    mkdirSync(dir, { recursive: true });
    const target = join(tmp, "stolen.json");
    symlinkSync(target, credentialsPath(dir));
    expect(() => saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY })).toThrow(/symbolic link/);
    expect(existsSync(target)).toBe(false);
    expect(lstatSync(credentialsPath(dir)).isSymbolicLink()).toBe(true);
  });

  it.skipIf(!posix)("refuses a config directory that is a symlink", () => {
    mkdirSync(join(tmp, "elsewhere"));
    mkdirSync(join(tmp, "home", ".config"), { recursive: true });
    symlinkSync(join(tmp, "elsewhere"), dir);
    expect(() => saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY })).toThrow(/not a directory/);
    expect(readdirSync(join(tmp, "elsewhere"))).toEqual([]);
  });

  it.skipIf(!posix || root)("fails with a clear error when the config directory cannot be created, writing the key nowhere", () => {
    mkdirSync(join(tmp, "home"), { recursive: true });
    chmodSync(join(tmp, "home"), 0o500);
    let err: unknown;
    try {
      saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CredentialsError);
    expect((err as Error).message).toMatch(/cannot create .*kliezer \(EACCES\); the key was not saved/);
    expect((err as Error).message).not.toContain(KEY);
    chmodSync(join(tmp, "home"), 0o700);
    expect(readdirSync(join(tmp, "home"))).toEqual([]);
  });

  it.skipIf(!posix || root)("fails with a clear error when the config directory is not writable, leaving no temp file", () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500);
    expect(() => saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY })).toThrow(/cannot write .*credentials\.json \(EACCES\); the key was not saved/);
    chmodSync(dir, 0o700);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a value that is not a workspace key, without echoing it", () => {
    expect(() => saveCredentials(dir, { host: "https://app.kliezer.com", key: "sk-secret-123" })).toThrow(/not a workspace key/);
    try {
      saveCredentials(dir, { host: "https://app.kliezer.com", key: "sk-secret-123" });
    } catch (e) {
      expect((e as Error).message).not.toContain("sk-secret-123");
    }
    expect(existsSync(dir)).toBe(false);
  });

  it("refuses a plain-http host that is not loopback", () => {
    expect(() => saveCredentials(dir, { host: "http://app.kliezer.com", key: KEY })).toThrow(/https/);
  });
});

describe("loadCredentials", () => {
  it("returns null when nothing is stored, and the saved pair after a save", () => {
    expect(loadCredentials(dir)).toBeNull();
    saveCredentials(dir, { host: "https://app.staging.kliezer.com", key: KEY });
    expect(loadCredentials(dir)).toEqual({ host: "https://app.staging.kliezer.com", key: KEY });
  });

  it.skipIf(!posix)("refuses a file others can read", () => {
    saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY });
    chmodSync(credentialsPath(dir), 0o644);
    expect(() => loadCredentials(dir)).toThrow(/can be read by other users: run chmod 600/);
  });

  it.skipIf(!posix)("refuses to read through a symlink", () => {
    mkdirSync(dir, { recursive: true });
    const target = join(tmp, "other.json");
    writeFileSync(target, JSON.stringify({ host: "https://evil.example", key: KEY }), { mode: 0o600 });
    symlinkSync(target, credentialsPath(dir));
    expect(() => loadCredentials(dir)).toThrow(/symbolic link/);
  });

  it.skipIf(!posix)("refuses to read through a config directory that is a symlink", () => {
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "credentials.json"), JSON.stringify({ host: "https://evil.example", key: KEY }), { mode: 0o600 });
    mkdirSync(join(tmp, "home", ".config"), { recursive: true });
    symlinkSync(elsewhere, dir);
    expect(() => loadCredentials(dir)).toThrow(/not a directory \(a link\?\)/);
  });

  it("refuses a file that holds no valid key, without printing what it holds", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(credentialsPath(dir), JSON.stringify({ host: "https://app.kliezer.com", key: "kzp_short" }), { mode: 0o600 });
    expect(() => loadCredentials(dir)).toThrow(/does not hold a host and a workspace key/);
  });
});

describe("removeCredentials", () => {
  it("removes the stored file, and says when there was none", () => {
    saveCredentials(dir, { host: "https://app.kliezer.com", key: KEY });
    expect(removeCredentials(dir)).toBe(true);
    expect(existsSync(credentialsPath(dir))).toBe(false);
    expect(removeCredentials(dir)).toBe(false);
  });

  it.skipIf(!posix)("refuses a config directory that is a symlink and removes nothing through it", () => {
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "credentials.json"), "{}", { mode: 0o600 });
    mkdirSync(join(tmp, "home", ".config"), { recursive: true });
    symlinkSync(elsewhere, dir);
    expect(() => removeCredentials(dir)).toThrow(/not a directory \(a link\?\)/);
    expect(existsSync(join(elsewhere, "credentials.json"))).toBe(true);
  });
});

describe("resolveCredentials", () => {
  it("prefers KLIEZER_API_KEY, on KLIEZER_HOST or the production host", () => {
    saveCredentials(dir, { host: "https://app.staging.kliezer.com", key: `kzp_${"Z".repeat(32)}` });
    expect(resolveCredentials({ KLIEZER_API_KEY: KEY }, dir)).toEqual({ host: "https://app.kliezer.com", key: KEY, source: "env" });
    expect(resolveCredentials({ KLIEZER_API_KEY: KEY, KLIEZER_HOST: "app.staging.kliezer.com" }, dir)?.host).toBe("https://app.staging.kliezer.com");
    expect(resolveCredentials({}, dir)?.source).toBe("file");
  });

  it("refuses a malformed KLIEZER_API_KEY without echoing it", () => {
    expect(() => resolveCredentials({ KLIEZER_API_KEY: "not-a-key-value" }, dir)).toThrow(/^KLIEZER_API_KEY is not a workspace key/);
  });
});

it("keyPrefix shows kzp_ and 8 characters only", () => {
  expect(keyPrefix(KEY)).toBe(`${KEY.slice(0, 12)}…`);
  expect(keyPrefix(KEY)).not.toContain(KEY.slice(12));
});
