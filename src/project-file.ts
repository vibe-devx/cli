// `.kliezer/project.json` (C28-F4-CL-3; hub C28 F4 AC2, AC3): which project a folder is, the version its files were
// pulled or last pushed at, and the API host. `push` sends the key only to that host if it is the key's own
// (`assertSameHost`), so a cloned folder naming a stranger's host gets nothing. Read and written without following a
// link: the folder `.kliezer` and the file must not be links; a write goes to a temp file renamed into place.
import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { normalizeHost } from "./client.js";

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export interface ProjectFile {
  project_id: string;
  base_version: string;
  host: string;
}

export class ProjectFileError extends Error {
  override name = "ProjectFileError";
}

export const projectFilePath = (root: string) => join(root, ".kliezer", "project.json");
const code = (err: unknown) => (err as NodeJS.ErrnoException).code;

/** The folder's project, null when it has no `.kliezer/project.json`. */
export function readProjectFile(root: string): ProjectFile | null {
  const dir = join(root, ".kliezer");
  try {
    if (!lstatSync(dir).isDirectory()) throw new ProjectFileError(`${dir} is not a folder (a link?)`);
  } catch (err) {
    if (code(err) === "ENOENT") return null;
    throw err;
  }
  let text: string;
  try {
    const fd = openSync(projectFilePath(root), constants.O_RDONLY | NOFOLLOW);
    try {
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    if (code(err) === "ENOENT") return null;
    if (code(err) === "ELOOP" || code(err) === "EMLINK") throw new ProjectFileError(`${projectFilePath(root)} is a link; refusing it`);
    throw err;
  }
  let v: Partial<ProjectFile>;
  try {
    v = JSON.parse(text) as Partial<ProjectFile>;
  } catch {
    throw new ProjectFileError(`${projectFilePath(root)} is not JSON`);
  }
  if (typeof v?.project_id !== "string" || !/^[\w-]{1,100}$/.test(v.project_id)) throw new ProjectFileError(`${projectFilePath(root)} has no valid project_id`);
  if (typeof v.base_version !== "string" || !/^[0-9a-f]{40}$/.test(v.base_version)) throw new ProjectFileError(`${projectFilePath(root)} has no valid base_version`);
  if (typeof v.host !== "string") throw new ProjectFileError(`${projectFilePath(root)} has no host`);
  return { project_id: v.project_id, base_version: v.base_version, host: normalizeHost(v.host) };
}

export function writeProjectFile(root: string, p: ProjectFile): void {
  const dir = join(root, ".kliezer");
  try {
    if (!lstatSync(dir).isDirectory()) throw new ProjectFileError(`${dir} is not a folder (a link?)`);
  } catch (err) {
    if (code(err) !== "ENOENT") throw err;
    mkdirSync(dir, { mode: 0o755 });
  }
  const tmp = join(dir, `.project.json.${randomBytes(6).toString("hex")}`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o644);
  try {
    writeSync(fd, `${JSON.stringify(p, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, projectFilePath(root));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
