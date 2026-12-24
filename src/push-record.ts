// What a push that landed writes to `.kliezer/files.json` (C39-F8-CL-g226, g244); the record itself is `pull-record.ts`.
import { join } from "node:path";
import { readRecord, stat, writeRecord, type Owner } from "./pull-record.js";

/** After a push of `sent` (path → hash) landed: those bytes are the project's. A file the push left out keeps its entry
 * while it is there; one the person deleted loses it, so one they make there later is their own. */
export function recordPush(root: string, owner: Owner, sent: ReadonlyMap<string, string>): void {
  const old = readRecord(root, owner);
  const names = new Set([...sent.keys()].map((p) => p.toLowerCase()));
  const rest = (m?: Map<string, string[]>) => [...(m ?? [])].filter(([p]) => !names.has(p.toLowerCase()) && stat(join(root, p)));
  const pulled = new Map(rest(old?.pulled));
  const pushed = new Map(rest(old?.pushed));
  // In any case: a pulled file renamed in case only is still the project's.
  const ours = new Set([...(old?.pulled ?? [])].flatMap(([p, list]) => list.map((sha) => `${sha} ${p.toLowerCase()}`)));
  for (const [path, sha] of sent) (ours.has(`${sha} ${path.toLowerCase()}`) ? pulled : pushed).set(path, [sha]);
  writeRecord(root, { project_id: owner.project_id, host: owner.host, pulled, pushed });
}
