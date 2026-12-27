// The pull itself (C28-F4-CL-3, moved here in C28-F4-CL-4 so `pull` and `dev` share it; a command imports no other
// command): writes the head version's files into `root` and `.kliezer/project.json`. The files come from the code zip, at
// the one version the listing named, with their executable bits (C28-F4-CL-g2: a request a file ran into the API's rate
// limit). The file route gives what the zip cannot: the root files the export writes or rewrites, and any file the zip
// lacks or holds at another size. Every path is checked before anything is written (`tree.ts`); a folder that is not
// empty and not this project is refused unless `force`. A file an earlier pull wrote that the version no longer has is removed if it
// was not changed since (`pull-record.ts`); a file with changes of the person's own stops the pull unless `force`; every other file of the folder the version does not have is left as it is.
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { readZip, zipExecutables, ZipError } from "./archive.js";
import { ApiError, notTheApi, printable, type Client } from "./client.js";
import type { Context } from "./context.js";
import { readProjectFile, writeProjectFile } from "./project-file.js";
import { planPull, readRecord, removePulled, sha256, writeRecord } from "./pull-record.js";
import type { Project } from "./sdk.js";
import { badPath, TreeError, writeInside } from "./tree.js";

/** The text route cuts a file at 1 MB; larger files come from the zip. */
const TEXT_MAX = 1024 * 1024;
/** No single file of a version is taken larger than this from the zip. */
export const ZIP_ENTRY_MAX = 64 * 1024 * 1024;

/** A root file the builder's export writes itself (`.env*`, `.npmrc`, `EXPORT.md`) or may rewrite (`package.json`, to add
 * font dependencies): the zip's is not the version's (the builder's `apps/api/src/export.ts`). */
const exportWrites = (path: string) => /^(package\.json|\.env(\.[^/]*)?|\.npmrc|EXPORT\.md)$/.test(path);
/** What the builder's export leaves out (`exported` in the same file): the client's raw files and the package layer. No
 * pull takes them, and a push keeps them from the head (`pushSkipped`). */
const staysOnline = (path: string) => /^(attachments|\.packages)(\/|$)/.test(path);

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
  if (listing.files.some((f) => typeof f?.path !== "string" || typeof f.size !== "number")) throw notTheApi(client.host, `/projects/${id}/files`);
  const attachments = listing.files.filter((f) => f.path.startsWith("attachments/")).length;
  // Before the checks below: a file that is never written cannot stop the pull (C48-F7-CL-1).
  listing.files = listing.files.filter((f) => !staysOnline(f.path));
  const seen = new Set<string>();
  for (const f of listing.files) {
    const why = badPath(f.path);
    if (why) throw new TreeError(`the server named the path ${JSON.stringify(printable(f.path))}: ${why}; nothing was written`);
    if (seen.has(f.path.toLowerCase())) throw new TreeError(`the server named ${JSON.stringify(printable(f.path))} twice; nothing was written`);
    seen.add(f.path.toLowerCase());
  }

  // Read everything first, then write: a refusal half way leaves the folder as it was. The code zip first: one request
  // for the files' bytes and their modes (the listing has none; the zip's external attributes keep a 100755 file's bit).
  const files = new Map<string, Uint8Array>();
  const executable = new Set<string>();
  let zip: Uint8Array | undefined;
  if (listing.files.length > 0) {
    const sizes = new Map<string, number>(listing.files.map((f) => [f.path, f.size]));
    // Over 1 MB the zip is the only source, so an export-written name is taken there too, at its listed size.
    const want = new Set(listing.files.filter((f) => f.size > TEXT_MAX || !exportWrites(f.path)).map((f) => f.path));
    ctx.status?.(`Pulling ${listing.files.length} files: downloading the code zip…`);
    zip = await sdk.downloadCode({ id: project.id, version });
    // The zip puts every file under one root folder (`<app>-<version>/`); the rest of the name is the file's path.
    const below = (p: string) => p.slice(p.indexOf("/") + 1);
    let got;
    try {
      for (const p of zipExecutables(zip)) if (p.includes("/")) executable.add(below(p));
      got = readZip(zip, (p) => p.includes("/") && want.has(below(p)), ZIP_ENTRY_MAX);
    } catch (err) {
      if (err instanceof ZipError) throw new TreeError(`the code zip was refused: ${printable(err.message)}; nothing was written`);
      throw err;
    }
    for (const e of got) if (e.data.length === sizes.get(below(e.path))) files.set(below(e.path), e.data);
  }
  // The file route, one request a file, for the rest: what the export writes itself, and any file the zip lacks or holds
  // at another size.
  const rest = listing.files.filter((f) => !files.has(f.path));
  for (const [i, f] of rest.entries()) {
    ctx.status?.(`Pulling: file ${listing.files.length - rest.length + i + 1} of ${listing.files.length}…`);
    if (f.size > TEXT_MAX) continue;
    try {
      const data = Buffer.from(await sdk.getFile({ id: project.id, path: f.path, version }), "utf8");
      if (data.length === f.size) files.set(f.path, data);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 415)) throw err;
    }
  }
  const missing = listing.files.filter((f) => !files.has(f.path));
  if (missing.length) {
    const names = missing.slice(0, 5).map((f) => printable(f.path)).join(", ");
    throw new TreeError(`the code zip lacks ${names} (or has another size of it) and the file route cannot give it; nothing was written`);
  }

  // What this pull will do to the folder, before anything in it changes: a link in the way is refused here.
  const owner = { project_id: project.id, host: client.host };
  const record = entries.length > 0 ? readRecord(root, owner) : null;
  const hashes = new Map([...files].map(([path, data]) => [path, sha256(data)]));
  const plan = planPull(root, owner, record, hashes, files.get(".gitignore"));
  const names = (paths: string[]) => paths.map((p) => `  ${printable(p)}\n`).join("");
  if (plan.changed.length && !force) {
    const why = record ? "you changed these files since kli last wrote or pushed them (or a pull was cut off while it wrote one)" : "this folder has no record of the files kli wrote (an older kli kept none), and these files differ from the project's";
    throw new TreeError(`${why}; the pull would write over them, so nothing was changed:\n${names(plan.changed)}Copy your changes elsewhere, then pull again with --force to write over these files`);
  }

  ctx.status?.(`Pulling: writing ${listing.files.length} files…`);
  mkdirSync(root, { recursive: true });
  // Again after making it: a link put in its place while the answers were read is refused too.
  if (lstatSync(root).isSymbolicLink()) throw new TreeError(`${root} is a link; nothing is written through it`);
  // The record first, with the bytes that may be there now and those to come: a pull cut off half way leaves each file as
  // one or the other, so the next pull still knows its own. The removals before the writes: on a case-insensitive disk
  // `Old.jsx` written over `old.jsx` is one file.
  writeRecord(root, plan.during);
  for (const [path, sha] of plan.blocking) {
    if (!removePulled(root, path, [sha])) throw new TreeError(`${printable(path)} was changed while the pull ran; it is kept: pull again`);
  }
  for (const path of plan.recased) removePulled(root, path);
  for (const path of plan.remove) removePulled(root, path, record?.pulled.get(path));
  for (const f of listing.files) writeInside(root, f.path, files.get(f.path)!, executable.has(f.path) ? 0o755 : 0o644);
  writeRecord(root, plan.after);
  writeProjectFile(root, { ...owner, base_version: version });
  ctx.status?.("");
  ctx.out(`Pulled ${printable(project.name)} at ${version.slice(0, 7)}: ${listing.files.length} files into ${root}\n`);
  if (attachments) ctx.out(`Not pulled: ${attachments} files in attachments/. They stay online, and a push keeps them.\n`);
  if (plan.changed.length) ctx.out(`Wrote over ${plan.changed.length} files with changes of your own, or that kli did not write:\n${names(plan.changed)}`);
  if (plan.remove.length) ctx.out(`Removed ${plan.remove.length} files that the project no longer has:\n${names(plan.remove)}`);
  if (plan.kept.length) {
    ctx.out(`Kept ${plan.kept.length} files that the project no longer has, because you changed or added them (the next push adds them back unless you delete them):\n${names(plan.kept)}`);
  }
  if (entries.length > 0 && !record) {
    ctx.out("This folder has no record of the files kli wrote (an older kli kept none): a file deleted in the project since then may still be here, and the next push would add it back. Delete such files, or pull into a new folder.\n");
  }
  return { zip };
}
