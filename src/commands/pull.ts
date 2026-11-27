// `kliezer pull <project> [dir] [--force]` (C28-F4-CL-3; hub C28 F4 AC2): writes the head version's files into `dir`
// (default: a folder named after the project) and `.kliezer/project.json`; the work is `pullProject` (`src/pull-project.ts`).
import { resolve } from "node:path";
import { notTheApi } from "../client.js";
import { signedIn, type Context } from "../context.js";
import { folderName, pullProject } from "../pull-project.js";

const USAGE = "usage: kliezer pull <project> [dir] [--force]";

export async function pull(args: string[], ctx: Context): Promise<void> {
  const force = args.includes("--force");
  const rest = args.filter((a) => a !== "--force");
  if (rest.length < 1 || rest.length > 2 || rest.some((a) => a.startsWith("-"))) throw new Error(USAGE);
  const id = rest[0]!;
  const { client } = signedIn(ctx);

  const project = await client.sdk.getProject({ id });
  if (typeof project?.id !== "string" || typeof project.name !== "string") throw notTheApi(client.host, `/projects/${id}`);
  await pullProject(ctx, client, project, resolve(ctx.cwd, rest[1] ?? folderName(project.name, project.id)), { force });
}
