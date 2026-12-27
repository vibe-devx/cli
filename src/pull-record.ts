// `.kliezer/files.json` (C39-F8-CL-g226): the SHA-256 of each file as `pull` wrote it and as `push` last sent it, so the
// next pull can tell the project's files from the person's own. A record proves nothing by itself: a file is removed only
// when its bytes on the disk are the ones the record names, so a stale or copied record removes no other content.
// No record (an older kli's folder), one of another project or host, or one that cannot be read is `null`: nothing is
// removed on it. Paths are checked again (`badPath`) and links are never followed.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync, type Stats } from "node:fs";
import { join } from "node:path";
import { readKliezerFile, writeKliezerFile } from "./project-file.js";
import { badPath, ignoredBy, parseGitignore, pushSkipped, TreeError } from "./tree.js";

const NAME = "files.json";

export interface Owner {
  project_id: string;
  host: string;
}

export interface PullRecord extends Owner {
  /** The bytes a pull wrote at a path; two while a pull is under way (the old and the new). */
  pulled: Map<string, string[]>;
  /** The bytes a push sent that no pull wrote: the person's, so never removed, but already in the project. */
  pushed: Map<string, string[]>;
}

export const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function hashes(v: unknown): Map<string, string[]> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const out = new Map<string, string[]>();
  for (const [path, list] of Object.entries(v)) {
    if (badPath(path) || !Array.isArray(list) || !list.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))) return null;
    out.set(path, list as string[]);
  }
  return out;
}

export function readRecord(root: string, owner: Owner): PullRecord | null {
  const text = readKliezerFile(root, NAME);
  if (text === null) return null;
  let v: Record<string, unknown> | null;
  try {
    v = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  const pulled = hashes(v?.pulled);
  const pushed = hashes(v?.pushed);
  if (!pulled || !pushed || v?.project_id !== owner.project_id || v.host !== owner.host) return null;
  return { project_id: owner.project_id, host: owner.host, pulled, pushed };
}

export function writeRecord(root: string, r: PullRecord): void {
  writeKliezerFile(root, NAME, { ...r, pulled: Object.fromEntries(r.pulled), pushed: Object.fromEntries(r.pushed) });
}

export function stat(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return null;
    throw err;
  }
}

/** One file under two names: a rename in case only, on a disk that ignores case. */
export function sameFile(root: string, p: string, q: string): boolean {
  const [a, b] = [stat(join(root, p)), stat(join(root, q))];
  return a !== null && b !== null && a.ino === b.ino && a.dev === b.dev;
}

/** The hash of the regular file at `path`, null when nothing is there; anything else on the way or at it is a TreeError.
 * A path in `gone` counts as already removed; `blocked` is told of a regular file where a folder goes, instead. */
export function onDisk(root: string, path: string, gone: ReadonlySet<string> = new Set(), blocked?: (file: string) => void): string | null {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join("/");
    const st = gone.has(at) ? null : stat(join(root, at));
    if (!st) return null;
    if (st.isSymbolicLink()) throw new TreeError(`${join(root, at)} is a link; nothing is written through it`);
    if (i < parts.length && st.isFile() && blocked) return blocked(at), null;
    if (i < parts.length && !st.isDirectory()) throw new TreeError(`${join(root, at)} is not a folder; nothing was changed`);
    if (i === parts.length && !st.isFile()) throw new TreeError(`${join(root, at)} is not a regular file; nothing was changed`);
  }
  return sha256(readFileSync(join(root, path)));
}

export interface PullPlan {
  /** Files an earlier pull wrote, unchanged since, that the version no longer has. */
  remove: string[];
  /** Files of the record the version no longer has that hold the person's own changes. */
  kept: string[];
  /** Files the version has under a name in another case, on a disk where both names are one file. */
  recased: string[];
  /** Files on the disk that the version would write other bytes over, and that no pull or push recorded as they are. */
  changed: string[];
  /** Files (path → hash) where the version has a folder, not in `remove`: they go too (`changed` names those with changes). */
  blocking: Map<string, string | null>;
  /** The record while the files are written, and after. */
  during: PullRecord;
  after: PullRecord;
}

/** What pulling the version `head` (path → hash) does to the folder; reads only. Throws when a link, a folder or another
 * non-regular file is where a file of the version goes. */
export function planPull(root: string, owner: Owner, record: PullRecord | null, head: ReadonlyMap<string, string>, gitignore: Uint8Array | undefined): PullPlan {
  const plan = { remove: [] as string[], kept: [] as string[], recased: [] as string[], changed: [] as string[], blocking: new Map<string, string | null>() };
  const pulled = record?.pulled ?? new Map<string, string[]>();
  const pushed = record?.pushed ?? new Map<string, string[]>();

  // A file push leaves out is never removed: no push brings it back. By the folder's .gitignore or the version's.
  const mine = stat(join(root, ".gitignore"))?.isFile() ? readFileSync(join(root, ".gitignore"), "utf8") : "";
  // A pattern that cannot be read (`[a-Z]`) could name any file: then none is removed. The next push says what is wrong.
  let rules: ReturnType<typeof parseGitignore>[] | null = null;
  try {
    rules = [mine, Buffer.from(gitignore ?? []).toString("utf8")].map(parseGitignore);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  const leftOut = (path: string) => {
    const parts = path.split("/");
    return !rules || pushSkipped(path) || rules.some((r) => parts.some((_, i) => ignoredBy(r, parts.slice(0, i + 1).join("/"), i < parts.length - 1)));
  };

  const inHead = new Map([...head.keys()].map((p) => [p.toLowerCase(), p]));
  const stay = new Set<string>();
  for (const path of new Set([...pulled.keys(), ...pushed.keys()])) {
    if (head.has(path)) continue;
    let sha: string | null;
    try {
      sha = onDisk(root, path);
    } catch (err) {
      if (err instanceof TreeError) continue; // no longer the file kli knew
      throw err;
    }
    if (sha === null) continue;
    const other = inHead.get(path.toLowerCase());
    if (other !== undefined && sameFile(root, path, other)) {
      plan.recased.push(path);
      continue;
    }
    if (!leftOut(path)) {
      if (pulled.get(path)?.includes(sha)) {
        plan.remove.push(path);
        continue;
      }
      plan.kept.push(path);
    }
    stay.add(path);
  }

  // By the lower-cased path: on a case-insensitive disk the file may be there under the name an earlier version had.
  const known = new Set([pulled, pushed].flatMap((m) => [...m].flatMap(([p, list]) => list.map((sha) => `${sha} ${p.toLowerCase()}`))));
  const gone = new Set(plan.remove);
  const parents = new Set(plan.remove.flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
  // The deepest first: a folder the removals leave empty goes with them (`removePulled`).
  for (const dir of [...parents].sort((a, b) => b.length - a.length)) {
    const st = stat(join(root, dir));
    if (st?.isDirectory() && readdirSync(join(root, dir)).every((n) => gone.has(`${dir}/${n}`))) gone.add(dir);
  }
  const block = (file: string) => {
    if (plan.blocking.has(file)) return;
    const sha = onDisk(root, file);
    plan.blocking.set(file, sha);
    if (!known.has(`${sha} ${file.toLowerCase()}`)) plan.changed.push(file);
    for (const p of plan.kept.filter((k) => sameFile(root, k, file))) plan.kept.splice(plan.kept.indexOf(p), 1);
    for (const p of [...stay].filter((k) => sameFile(root, k, file))) stay.delete(p);
  };
  for (const [path, want] of head) {
    const sha = onDisk(root, path, gone, block);
    if (sha !== null && sha !== want && !known.has(`${sha} ${path.toLowerCase()}`)) plan.changed.push(path);
  }

  const only = (m: Map<string, string[]>) => new Map([...m].filter(([p]) => stay.has(p)));
  const during = new Map(pulled);
  for (const [path, sha] of head) during.set(path, [...new Set([...(pulled.get(path) ?? []), sha])]);
  return {
    ...plan,
    during: { ...owner, pulled: during, pushed },
    after: { ...owner, pulled: new Map([...only(pulled), ...[...head].map(([p, sha]) => [p, [sha]] as [string, string[]])]), pushed: only(pushed) },
  };
}

/** Removes a file `planPull` named, and the folders that leaves empty. With `hashes`, only while its bytes are one of
 * them: a file saved since the plan stays, and the answer is false. */
export function removePulled(root: string, path: string, hashes?: (string | null)[]): boolean {
  const sha = onDisk(root, path);
  if (sha === null) return true;
  if (hashes && !hashes.includes(sha)) return false;
  unlinkSync(join(root, path));
  const parts = path.split("/");
  while (parts.pop() !== undefined && parts.length) {
    try {
      rmdirSync(join(root, ...parts));
    } catch {
      return true; // not empty
    }
  }
  return true;
}
