import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * One temp root per run (hub C39-F5-CL-g69, admin's shape). The tests make `kliezer-*` folders with
 * `mkdtempSync(join(tmpdir(), …))`; a test that dies before its own cleanup leaves them in the system temp folder.
 * `os.tmpdir()` reads `TMPDIR` on every call and the workers and spawned bins inherit the environment, so every temp
 * dir of the run lands under this folder, which goes at the end of the run.
 */
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), "kliezer-run-"));
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
