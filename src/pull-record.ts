// `.kliezer/files.json` (C39-F8-CL-g226): the SHA-256 of each file as `pull` wrote it and as `push` last sent it, so the
// next pull can tell the project's files from the person's own. A record proves nothing by itself: a file is removed only
// when its bytes on the disk are the ones a pull wrote, so a stale, copied or hostile record removes no other content.
// No record (an older kli's folder), one of another project or host, or one that cannot be read is `null`: nothing is
// removed on it. Paths are checked again (`badPath`) and links are never followed.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, rmdirSync, unlinkSync, type Stats } from "node:fs";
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

function stat(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return null;
    throw err;
  }
}

/** The hash of the regular file at `path`, null when nothing is there; anything else on the way or at it is a TreeError.
 * A path in `gone` counts as already removed. */
function onDisk(root: string, path: string, gone: ReadonlySet<string> = new Set()): string | null {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join("/");
    const st = gone.has(at) ? null : stat(join(root, at));
    if (!st) return null;
    if (st.isSymbolicLink()) throw new TreeError(`${join(root, at)} is a link; nothing is written through it`);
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
  /** The record while the files are written, and after. */
  during: PullRecord;
  after: PullRecord;
}

/** What pulling the version `head` (path → hash) does to the folder; reads only. Throws when a link, a folder or another
 * non-regular file is where a file of the version goes. */
export function planPull(root: string, owner: Owner, record: PullRecord | null, head: ReadonlyMap<string, string>, gitignore: Uint8Array | undefined): PullPlan {
  const plan = { remove: [] as string[], kept: [] as string[], recased: [] as string[], changed: [] as string[] };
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
    const [a, b] = [stat(join(root, path)), other === undefined ? null : stat(join(root, other))];
    if (a && b && a.ino === b.ino && a.dev === b.dev) {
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
  for (const [path, want] of head) {
    const sha = onDisk(root, path, gone);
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

/** Removes a file `planPull` named, and the folders that leaves empty. */
export function removePulled(root: string, path: string): void {
  if (onDisk(root, path) === null) return;
  unlinkSync(join(root, path));
  const parts = path.split("/");
  while (parts.pop() !== undefined && parts.length) {
    try {
      rmdirSync(join(root, ...parts));
    } catch {
      return; // not empty
    }
  }
}

/** After a push of `sent` (path → hash) landed: those bytes are the project's. A file the push left out keeps its entry
 * while it is there; one the person deleted loses it, so one they make there later is their own. */
export function recordPush(root: string, owner: Owner, sent: ReadonlyMap<string, string>): void {
  const old = readRecord(root, owner);
  const names = new Set([...sent.keys()].map((p) => p.toLowerCase()));
  const rest = (m?: Map<string, string[]>) => [...(m ?? [])].filter(([p]) => !names.has(p.toLowerCase()) && stat(join(root, p)));
  const pulled = new Map(rest(old?.pulled));
  const pushed = new Map(rest(old?.pushed));
  for (const [path, sha] of sent) (old?.pulled.get(path)?.includes(sha) ? pulled : pushed).set(path, [sha]);
  writeRecord(root, { project_id: owner.project_id, host: owner.host, pulled, pushed });
}
