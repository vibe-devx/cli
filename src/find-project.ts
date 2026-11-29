// The project an argument names (C28-F4-CL-g2), for `pull` and `dev`: its id, else its whole name in any case among the
// key's workspace's projects. A name several projects have is listed with their ids, never picked between. Also the
// project list itself, every page of it (`projects` prints it).
import { ApiError, notTheApi, printable, type Client } from "./client.js";
import type { Project } from "./sdk.js";

/** What an id is made of. Anything else (a space, `..`) can only be a name, and is never put in a URL path. */
const ID = /^[A-Za-z0-9_-]+$/;

const isProject = (p: unknown): p is Project => typeof (p as Partial<Project> | null)?.id === "string" && typeof (p as Partial<Project>).name === "string";

/** Every project of the key's workspace, newest first, following `next` page by page. */
export async function allProjects(client: Client): Promise<Project[]> {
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
  return all;
}

export async function findProject(client: Client, wanted: string): Promise<Project> {
  if (ID.test(wanted)) {
    try {
      const project = await client.sdk.getProject({ id: wanted });
      if (!isProject(project)) throw notTheApi(client.host, `/projects/${wanted}`);
      return project;
    } catch (err) {
      // The API's own 404 only: no project has this id, so it may be a name. A page that is not the API's stays an error.
      if (!(err instanceof ApiError && err.status === 404 && err.code !== "not_json")) throw err;
    }
  }
  const all = await allProjects(client);
  if (!all.every(isProject)) throw notTheApi(client.host, "/projects");
  const name = wanted.toLowerCase();
  const named = all.filter((p) => p.name.toLowerCase() === name);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    const rows = named.map((p) => `  ${printable(p.id)}  ${printable(p.name)}`).join("\n");
    throw new Error(`${named.length} projects are named "${printable(wanted)}": use the id of the one you mean\n${rows}`);
  }
  throw new Error(`no project with the id or name "${printable(wanted)}" in the workspace of this key (kli projects lists them; a name with spaces needs quotes)`);
}
