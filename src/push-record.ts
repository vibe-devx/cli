// What a push reads from `.kliezer/files.json` before it is sent, and writes there once it landed (C39-F8-CL-g226, g244;
// C48-F7-CL-g1); the record itself is `pull-record.ts`.
import { join } from "node:path";
import { ZIP_ENTRY_MAX } from "./pull-project.js";
import { onDisk, readRecord, sameFile, stat, writeRecord, type Owner, type PullRecord } from "./pull-record.js";
import { TEMPLATE_OWNED, templateOwned } from "./template-owned.js";

/** The files a push of `sent` leaves out although the person may have changed them, sorted: each template-owned one and
 * each file kli once pulled or pushed, unless its bytes are the recorded ones. `skipped` is what the walk left out. */
export function changedLeftOut(root: string, owner: Owner, sent: readonly string[], skipped: readonly string[]): string[] {
  let record: PullRecord | null = null;
  try {
    record = readRecord(root, owner);
  } catch {
    // Not readable is no record: it does not stop a push, and `recordPush` failing on it is the push's warning.
  }
  const recorded = [record?.pulled, record?.pushed].flatMap((m) => [...(m ?? [])]);
  const known = new Set(recorded.flatMap(([p, list]) => list.map((sha) => `${sha} ${p.toLowerCase()}`)));
  const names = new Set(sent.map((p) => p.toLowerCase()));
  const left: string[] = [];
  // `skipped` first, for the name on the disk; it has a folder left out whole, not the template-owned file in it.
  for (const group of [skipped.filter(templateOwned), recorded.map(([p]) => p), TEMPLATE_OWNED]) {
    const more = [...new Set(group)].filter((p) => !names.has(p.toLowerCase()));
    left.push(...more);
    for (const p of more) names.add(p.toLowerCase());
  }
  const changed = (path: string) => {
    try {
      const st = stat(join(root, path));
      // Deleted, or a folder now: that one's files are sent or left out under their own names, but not a template-owned one's.
      if (!st || (st.isDirectory() && !templateOwned(path))) return false;
      // No recorded file is that large, and one the push leaves out has no limit: not read into memory to find out.
      if (st.size > ZIP_ENTRY_MAX) return true;
      return !known.has(`${onDisk(root, path)} ${path.toLowerCase()}`);
    } catch {
      return true; // a link, a folder or an unreadable file is not what kli wrote
    }
  };
  return left.filter(changed).sort();
}

/** After a push of `sent` (path → hash) landed: those bytes are the project's. A file the push left out keeps its entry
 * while it is there; one the person deleted loses it, so one they make there later is their own. */
export function recordPush(root: string, owner: Owner, sent: ReadonlyMap<string, string>): void {
  const old = readRecord(root, owner);
  const names = new Set([...sent.keys()].map((p) => p.toLowerCase()));
  const rest = (m?: Map<string, string[]>) => [...(m ?? [])].filter(([p]) => !names.has(p.toLowerCase()) && stat(join(root, p)));
  const pulled = new Map(rest(old?.pulled));
  const pushed = new Map(rest(old?.pushed));
  // A pulled file renamed in case only is still the project's; a copy beside it under a name in another case is not.
  const pulledAs = new Map([...(old?.pulled.keys() ?? [])].map((p) => [p.toLowerCase(), p]));
  for (const [path, sha] of sent) {
    const was = old?.pulled.has(path) ? path : pulledAs.get(path.toLowerCase());
    const same = was !== undefined && (was === path || !stat(join(root, was)) || sameFile(root, was, path));
    (same && old?.pulled.get(was)?.includes(sha) ? pulled : pushed).set(path, [sha]);
  }
  writeRecord(root, { project_id: owner.project_id, host: owner.host, pulled, pushed });
}
