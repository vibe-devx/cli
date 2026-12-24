// What a push that landed writes to `.kliezer/files.json` (C39-F8-CL-g226, g244); the record itself is `pull-record.ts`.
import { join } from "node:path";
import { readRecord, sameFile, stat, writeRecord, type Owner } from "./pull-record.js";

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
