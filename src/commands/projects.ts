// `kliezer projects` (hub C28 F4 AC2): every project of the key's workspace, newest first (`find-project.ts` reads them).
import { printable } from "../client.js";
import { signedIn, type Context } from "../context.js";
import { allProjects } from "../find-project.js";

export async function projects(_args: string[], ctx: Context): Promise<void> {
  const { client } = signedIn(ctx);
  const all = await allProjects(client);
  if (all.length === 0) return ctx.out("No projects in this workspace.\n");
  const rows = [["ID", "NAME", "STATUS", "UPDATED"], ...all.map((p) => [p.id, p.name, p.status, p.updated_at].map((v) => printable(String(v))))];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  ctx.out(rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ")).join("\n") + "\n");
}
