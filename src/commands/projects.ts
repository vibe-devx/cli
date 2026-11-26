// `kliezer projects` (hub C28 F4 AC2): every project of the key's workspace, newest first, following `next` page by page.
import { notTheApi, printable } from "../client.js";
import { signedIn, type Context } from "../context.js";
import type { Project } from "../sdk.js";

export async function projects(_args: string[], ctx: Context): Promise<void> {
  const { client } = signedIn(ctx);
  const all: Project[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.sdk.listProjects({ cursor });
    if (!Array.isArray(page?.projects) || !(typeof page.next === "string" || page.next === null)) throw notTheApi(client.host, "/projects");
    all.push(...page.projects);
    cursor = page.next ?? undefined;
    if (cursor !== undefined && seen.has(cursor)) throw new Error(`${client.host} answered the same page cursor twice`);
    if (cursor !== undefined) seen.add(cursor);
  } while (cursor !== undefined);
  if (all.length === 0) return ctx.out("No projects in this workspace.\n");
  const rows = [["ID", "NAME", "STATUS", "UPDATED"], ...all.map((p) => [p.id, p.name, p.status, p.updated_at].map((v) => printable(String(v))))];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  ctx.out(rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ")).join("\n") + "\n");
}
