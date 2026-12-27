// Which bytes the record (`pull-record.ts`) says are the project's, for the pull, which stops for any others, and the push,
// which names a file it leaves out with any others (C48-F7-CL-g1).
import type { PullRecord } from "./pull-record.js";
import { templateOwned } from "./template-owned.js";

/** `<hash> <path>` of every file a pull wrote or a push sent. By the lower-cased path: on a case-insensitive disk the file
 * may be there under the name an earlier version had. Not a template-owned file a push sent (an older kli's list was
 * shorter): the platform kept its own copy, so the person's bytes are only on this disk. */
export function knownBytes(record: PullRecord | null): Set<string> {
  const pushed = [...(record?.pushed ?? [])].filter(([path]) => !templateOwned(path));
  return new Set([...(record?.pulled ?? []), ...pushed].flatMap(([path, list]) => list.map((sha) => `${sha} ${path.toLowerCase()}`)));
}
