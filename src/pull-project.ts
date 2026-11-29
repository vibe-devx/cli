// The pull itself (C28-F4-CL-3, moved here in C28-F4-CL-4 so `pull` and `dev` share it; a command imports no other
// command): writes the head version's files into `root` and `.kliezer/project.json`. Text files come from the file
// route; a file the route calls binary (415), one over its 1 MB, or one whose text is not its listed size comes from the
// code zip, all at the one version the listing named; each file's executable bit is the zip's (the zip is always read
// for it). Every path is checked before anything is written (`tree.ts`); a folder that is not empty and not this
// project is refused unless `force`. Files of the folder the version does not have are left as they are.
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { readZip, zipExecutables, ZipError } from "./archive.js";
import { ApiError, notTheApi, printable, type Client } from "./client.js";
import type { Context } from "./context.js";
import { readProjectFile, writeProjectFile } from "./project-file.js";
import type { Project } from "./sdk.js";
import { badPath, TreeError, writeInside } from "./tree.js";

/** The text route cuts a file at 1 MB; larger files come from the zip. */
const TEXT_MAX = 1024 * 1024;
/** No single file of a version is taken larger than this from the zip. */
const ZIP_ENTRY_MAX = 64 * 1024 * 1024;

/** The folder a pull writes into when no `dir` is given (`pull`'s and `dev`'s). */
export function folderName(name: string, id: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return slug || id;
}

/** Pulls `project` (as the API answered it) into `root`, an absolute path; returns the code zip it read (of the version
 * written to `.kliezer/project.json`), if any. On a terminal a status line says how far it is. */
export async function pullProject(
  ctx: Context,
  client: Client,
  project: Project,
  root: string,
  opts: { force: boolean },
): Promise<{ zip: Uint8Array | undefined }> {
  try {
    return await pullInto(ctx, client, project, root, opts);
  } finally {
    ctx.status?.("");
  }
}

async function pullInto(
  ctx: Context,
  client: Client,
  project: Project,
  root: string,
  opts: { force: boolean },
): Promise<{ zip: Uint8Array | undefined }> {
  const sdk = client.sdk;
  const force = opts.force;
  const id = project.id;
  // The folder: missing, empty, this project's, or --force.
  let entries: string[] = [];
  try {
    const st = lstatSync(root);
    if (st.isSymbolicLink()) throw new TreeError(`${root} is a link; nothing is written through it`);
    if (!st.isDirectory()) throw new TreeError(`${root} is not a folder`);
    entries = readdirSync(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (entries.length > 0 && !force) {
    const mine = readProjectFile(root);
    if (!mine || mine.project_id !== project.id || mine.host !== client.host) {
      throw new TreeError(`${root} is not empty and is not a pull of this project: pull into an empty folder, or pass --force to write over it`);
    }
  }

  ctx.status?.("Pulling: listing the files…");
  const listing = await sdk.listFiles({ id: project.id });
  if (!Array.isArray(listing?.files) || !(typeof listing.version === "string" || listing.version === null)) throw notTheApi(client.host, `/projects/${id}/files`);
  if (listing.version === null) throw new Error(`${printable(project.name)} has no version yet: send it a message in the editor first`);
  const version = listing.version;
  if (!/^[0-9a-f]{40}$/.test(version)) throw notTheApi(client.host, `/projects/${id}/files`);
  const seen = new Set<string>();
  for (const f of listing.files) {
    if (typeof f?.path !== "string" || typeof f.size !== "number") throw notTheApi(client.host, `/projects/${id}/files`);
    const why = badPath(f.path);
    if (why) throw new TreeError(`the server named the path ${JSON.stringify(printable(f.path))}: ${why}; nothing was written`);
    if (seen.has(f.path.toLowerCase())) throw new TreeError(`the server named ${JSON.stringify(printable(f.path))} twice; nothing was written`);
    seen.add(f.path.toLowerCase());
  }

  // Read everything first, then write: a refusal half way leaves the folder as it was.
  const files = new Map<string, Uint8Array>();
  const fromZip: string[] = [];
  for (const [i, f] of listing.files.entries()) {
    ctx.status?.(`Pulling: file ${i + 1} of ${listing.files.length}…`);
    if (f.size > TEXT_MAX) {
      fromZip.push(f.path);
      continue;
    }
    try {
      const text = await sdk.getFile({ id: project.id, path: f.path, version });
      const data = Buffer.from(text, "utf8");
      if (data.length === f.size) files.set(f.path, data);
      else fromZip.push(f.path);
    } catch (err) {
      if (err instanceof ApiError && err.status === 415) fromZip.push(f.path);
      else throw err;
    }
  }
  // The zip always: the listing has no modes, and its external attributes keep a 100755 file's executable bit.
  const executable = new Set<string>();
  let zip: Uint8Array | undefined;
  if (listing.files.length > 0) {
    const want = new Set(fromZip);
    ctx.status?.("Pulling: downloading the code zip…");
    zip = await sdk.downloadCode({ id: project.id, version });
    // The zip puts every file under one root folder (`<app>-<version>/`); the rest of the name is the file's path.
    const below = (p: string) => p.slice(p.indexOf("/") + 1);
    let got;
    try {
      for (const p of zipExecutables(zip)) if (p.includes("/")) executable.add(below(p));
      got = want.size ? readZip(zip, (p) => p.includes("/") && want.has(below(p)), ZIP_ENTRY_MAX) : [];
    } catch (err) {
      if (err instanceof ZipError) throw new TreeError(`the code zip was refused: ${printable(err.message)}; nothing was written`);
      throw err;
    }
    for (const e of got) {
      const sized = listing.files.find((f) => f.path === below(e.path));
      if (sized && e.data.length !== sized.size) throw new TreeError(`${printable(below(e.path))} in the zip is not its listed size; nothing was written`);
      files.set(below(e.path), e.data);
    }
    const missing = fromZip.filter((p) => !files.has(p));
    if (missing.length) throw new TreeError(`the code zip lacks ${missing.slice(0, 5).map((p) => printable(p)).join(", ")}; nothing was written`);
  }

  ctx.status?.(`Pulling: writing ${listing.files.length} files…`);
  mkdirSync(root, { recursive: true });
  // Again after making it: a link put in its place while the answers were read is refused too.
  if (lstatSync(root).isSymbolicLink()) throw new TreeError(`${root} is a link; nothing is written through it`);
  for (const f of listing.files) writeInside(root, f.path, files.get(f.path)!, executable.has(f.path) ? 0o755 : 0o644);
  writeProjectFile(root, { project_id: project.id, base_version: version, host: client.host });
  ctx.status?.("");
  ctx.out(`Pulled ${printable(project.name)} at ${version.slice(0, 7)}: ${listing.files.length} files into ${root}\n`);
  return { zip };
}
