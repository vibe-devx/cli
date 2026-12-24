// The lock file that `kli dev`'s `npm install` rewrites (C39-F8-CL-g227), kept known to the pull's record.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readRecord, sha256, writeRecord, type Owner } from "./pull-record.js";

/** Before `npm install`: the returned function, called after it, records the `package-lock.json` npm rewrote (npm's own
 * version formats it), so the next pull does not take it for the person's change. Not when they had changed it or
 * `package.json` before. */
export function noteInstall(root: string, owner: Owner): () => void {
  const lock = "package-lock.json";
  const isFile = (path: string) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true;
  const known = (path: string) => {
    if (!isFile(path)) return false;
    const [r, sha] = [readRecord(root, owner), sha256(readFileSync(join(root, path)))];
    return [r?.pulled, r?.pushed].some((m) => m?.get(path)?.includes(sha));
  };
  if (!known(lock) || !known("package.json")) return () => {};
  return () => {
    const r = readRecord(root, owner);
    if (!r || !isFile(lock) || known(lock)) return;
    const sha = sha256(readFileSync(join(root, lock)));
    const m = r.pulled.has(lock) ? r.pulled : r.pushed;
    m.set(lock, [...(m.get(lock) ?? []), sha]);
    writeRecord(root, r);
  };
}
