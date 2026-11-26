// The stored workspace key (hub C28 F4 AC1, D9): `~/.config/kliezer/credentials.json`, `{ host, key }`, mode 0600, or
// `KLIEZER_API_KEY` (with `KLIEZER_HOST`, default the production API). The key is never printed: callers show
// `keyPrefix(key)`, and `maskKeys` (client.ts) scrubs any key out of a text before it reaches the terminal.
//
// A write goes to a fresh temp file opened with O_CREAT|O_EXCL|O_NOFOLLOW and mode 0600, then renamed over the file, so the
// file is never world-readable, even for a moment, and a symlink planted at the path is refused (never written through).
// A read opens with O_NOFOLLOW and refuses a file group or others can read (POSIX). On Windows the file sits in the
// user's profile, whose ACL already keeps it to the user; mode bits and O_NOFOLLOW do not apply there.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeHost, DEFAULT_HOST } from "./client.js";

/** A workspace key's form (platform `src/features/workspace-keys/service.ts` KEY_FORM). */
export const KEY_FORM = /^kzp_[0-9A-Za-z]{32}$/;

export interface Credentials {
  /** The API origin the key was checked against, e.g. `https://app.kliezer.com`; the key goes to no other host. */
  host: string;
  key: string;
}

export interface Resolved extends Credentials {
  source: "env" | "file";
}

export class CredentialsError extends Error {
  override name = "CredentialsError";
}

const WIN = process.platform === "win32";
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export function defaultConfigDir(): string {
  return join(homedir(), ".config", "kliezer");
}

export function credentialsPath(dir: string): string {
  return join(dir, "credentials.json");
}

/** What the platform's key list shows: `kzp_` and the next 8 characters. */
export function keyPrefix(key: string): string {
  return `${key.slice(0, 12)}…`;
}

export function assertKeyForm(key: string, where: string): void {
  if (!KEY_FORM.test(key)) throw new CredentialsError(`${where} is not a workspace key (kzp_ and 32 letters or digits)`);
}

function code(err: unknown): string {
  return (err as NodeJS.ErrnoException)?.code ?? "unknown error";
}

export function saveCredentials(dir: string, creds: Credentials): void {
  assertKeyForm(creds.key, "the key");
  const host = normalizeHost(creds.host);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new CredentialsError(`cannot create ${dir} (${code(err)}); the key was not saved`);
  }
  const dirStat = lstatSync(dir);
  if (!dirStat.isDirectory()) throw new CredentialsError(`${dir} is not a directory (a link?); the key was not saved`);
  const file = credentialsPath(dir);
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) throw new CredentialsError(`${file} is a symbolic link; refusing to write the key through it`);
    if (!st.isFile()) throw new CredentialsError(`${file} is not a regular file; the key was not saved`);
  } catch (err) {
    if (err instanceof CredentialsError) throw err;
    if (code(err) !== "ENOENT") throw new CredentialsError(`cannot read ${file} (${code(err)}); the key was not saved`);
  }
  const tmp = join(dir, `.credentials.${randomBytes(8).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
    writeSync(fd, `${JSON.stringify({ host, key: creds.key }, null, 2)}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      // nothing was created, or it is gone already
    }
    throw new CredentialsError(`cannot write ${file} (${code(err)}); the key was not saved`);
  }
}

/** The stored credentials, or null when none are stored. */
export function loadCredentials(dir: string): Credentials | null {
  try {
    if (!lstatSync(dir).isDirectory()) throw new CredentialsError(`${dir} is not a directory (a link?); refusing to read a key from it`);
  } catch (err) {
    if (err instanceof CredentialsError) throw err;
    if (code(err) === "ENOENT") return null;
    throw new CredentialsError(`cannot read ${dir} (${code(err)})`);
  }
  const file = credentialsPath(dir);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | NOFOLLOW);
  } catch (err) {
    if (code(err) === "ENOENT") return null;
    if (code(err) === "ELOOP") throw new CredentialsError(`${file} is a symbolic link; refusing to read a key through it`);
    throw new CredentialsError(`cannot read ${file} (${code(err)})`);
  }
  let text: string;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new CredentialsError(`${file} is not a regular file`);
    if (!WIN && (st.mode & 0o077) !== 0) {
      throw new CredentialsError(`${file} can be read by other users: run chmod 600 ${file}, or kliezer login again`);
    }
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CredentialsError(`${file} is not valid JSON: run kliezer login again`);
  }
  const { host, key } = (parsed ?? {}) as Partial<Credentials>;
  if (typeof host !== "string" || typeof key !== "string" || !KEY_FORM.test(key)) {
    throw new CredentialsError(`${file} does not hold a host and a workspace key: run kliezer login again`);
  }
  return { host: normalizeHost(host), key };
}

/** Removes the stored key; false when none was stored. */
export function removeCredentials(dir: string): boolean {
  const file = credentialsPath(dir);
  try {
    if (!lstatSync(dir).isDirectory()) throw new CredentialsError(`${dir} is not a directory (a link?); refusing to remove a key through it`);
    lstatSync(file);
  } catch (err) {
    if (err instanceof CredentialsError) throw err;
    if (code(err) === "ENOENT") return false;
    throw new CredentialsError(`cannot read ${file} (${code(err)})`);
  }
  try {
    rmSync(file);
  } catch (err) {
    throw new CredentialsError(`cannot remove ${file} (${code(err)})`);
  }
  return true;
}

/** `KLIEZER_API_KEY` (with `KLIEZER_HOST`) wins over the stored file; null when neither is there. */
export function resolveCredentials(env: NodeJS.ProcessEnv, dir: string): Resolved | null {
  const envKey = env.KLIEZER_API_KEY;
  if (envKey !== undefined && envKey !== "") {
    assertKeyForm(envKey, "KLIEZER_API_KEY");
    return { host: normalizeHost(env.KLIEZER_HOST || DEFAULT_HOST), key: envKey, source: "env" };
  }
  const stored = loadCredentials(dir);
  return stored ? { ...stored, source: "file" } : null;
}
