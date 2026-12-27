// `kliezer push [dir]` (C28-F4-CL-3; hub C28 F4 AC3, F3's contract slice): packs the pulled folder's tree (`tree.ts`:
// what the platform keeps from the head and `.gitignore` left out, a path it would lose refused, links refused, the
// limits checked before reading), names the files it left out that hold the person's changes (C48-F7-CL-g1),
// sends it as a tar.gz with `base_version` and one `Idempotency-Key` for this push, then polls `GET …/push/:operation`
// until `done` or `failed`. A dropped connection or `409 in_progress` sends the same request again with the same key, so
// the platform makes at most one push of it. Only `done` moves `base_version`; every failure prints what to do.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { tarGz } from "../archive.js";
import { ApiError, assertSameHost, describeError, MAX_RETRY_AFTER, notTheApi, printable } from "../client.js";
import { signedIn, type Context } from "../context.js";
import { readProjectFile, writeProjectFile } from "../project-file.js";
import type { Push } from "../sdk.js";
import { sha256 } from "../pull-record.js";
import { changedLeftOut, recordPush } from "../push-record.js";
import { LIMITS, readTreeFile, TreeError, walkTree } from "../tree.js";

const USAGE = "usage: kli push [dir]";
/** How often the push's state is read, and for how long before the CLI stops waiting. */
export const POLL_MS = 2000;
export const POLL_LIMIT_MS = 30 * 60 * 1000;
/** Tries of one request (the POST, or one poll) on a dropped connection or `in_progress`. */
const TRIES = 4;

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function push(args: string[], ctx: Context): Promise<void> {
  if (args.length > 1 || args.some((a) => a.startsWith("-"))) throw new Error(USAGE);
  const root = resolve(ctx.cwd, args[0] ?? ".");
  const pf = readProjectFile(root);
  if (!pf) throw new TreeError(`${root} is not a pulled project (no .kliezer/project.json): run kli pull <project> first`);
  const { client } = signedIn(ctx);
  assertSameHost(client.host, pf.host);
  const sleep = ctx.sleep ?? sleepReal;

  const skipped: string[] = [];
  const tree = walkTree(root, (path) => skipped.push(path));
  const entries = tree.map((f) => ({ path: f.path, data: readTreeFile(root, f), executable: f.executable }));
  const body = tarGz(
    entries,
    Math.floor((ctx.now?.() ?? Date.now()) / 1000),
  );
  if (body.length > LIMITS.packedBytes) throw new TreeError(`the packed tree is ${body.length} bytes, over the ${LIMITS.packedBytes} a push may send; nothing was sent`);

  const key = randomUUID();
  const retrying = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (err) {
        if (!(err instanceof ApiError) || attempt >= TRIES) throw err;
        if (err.status === 0) await sleep(1000 * attempt);
        else if (err.status === 409 && err.code === "in_progress") await sleep(1000 * Math.min(err.retryAfter ?? 2, MAX_RETRY_AFTER));
        else throw err;
        ctx.err(`${what}: trying again (${attempt}/${TRIES - 1})\n`);
      }
    }
  };

  ctx.out(`Pushing ${tree.length} files (${body.length} bytes) on ${pf.base_version.slice(0, 7)}…\n`);
  // Before the push is sent: a check that fails may fail for want of one of these.
  const changed = changedLeftOut(root, pf, tree.map((f) => f.path), skipped);
  if (changed.length) {
    ctx.out(
      `Left out ${changed.length} files that are not as kli last wrote or pushed them (or that it has no record of). kli never sends them, or .gitignore names them: the new version will not have your changes to them.\n${changed.map((p) => `  ${printable(p)}\n`).join("")}`,
    );
  }
  let operation: string;
  try {
    const op = await retrying("sending", () => client.sdk.push({ id: pf.project_id, base: pf.base_version, idempotencyKey: key }, body));
    if (typeof op?.operation !== "string" || !op.operation) throw notTheApi(client.host, `/projects/${pf.project_id}/push`);
    operation = op.operation;
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    if (err.status === 0) throw new Error(`${describeError(err)}. .kliezer/project.json is unchanged: push again (if this push did land, the platform answers stale_base and you pull first).`);
    throw explained(err.code, err.message, err.fields, pf.project_id, client.host) ?? err;
  }

  const started = ctx.now?.() ?? Date.now();
  let result: Push;
  for (;;) {
    result = await retrying("reading the push", () => client.sdk.getPush({ id: pf.project_id, operation }));
    if (result?.state === "done" || result?.state === "failed") break;
    if (result?.state !== "running") throw notTheApi(client.host, `/projects/${pf.project_id}/push/${operation}`);
    if ((ctx.now?.() ?? Date.now()) - started >= POLL_LIMIT_MS) {
      throw new Error(`the push still runs after ${POLL_LIMIT_MS / 60000} minutes; see the project's history in the editor (${client.host}/projects/${pf.project_id}). .kliezer/project.json is unchanged: pull before you push again`);
    }
    await sleep(POLL_MS);
  }

  if (result.state === "failed") {
    const e = result.error ?? { code: "failed", message: "The push failed." };
    const { code, message, ...fields } = e;
    throw explained(String(code), String(message), fields, pf.project_id, client.host) ?? new Error(`${printable(String(message))} (${printable(String(code))})`);
  }
  if (typeof result.version !== "string" || !/^[0-9a-f]{40}$/.test(result.version)) throw notTheApi(client.host, `/projects/${pf.project_id}/push/${operation}`);
  writeProjectFile(root, { ...pf, base_version: result.version });
  try {
    recordPush(root, pf, new Map(entries.map((e) => [e.path, sha256(e.data)])));
  } catch (err) {
    ctx.err(`The push landed, but .kliezer/files.json could not be written (${printable((err as Error).message)}): the next pull may list files you pushed as changed.\n`);
  }
  ctx.out(`Pushed version ${result.version.slice(0, 7)} (${result.files_changed ?? 0} files changed)\n`);
  if (result.preview_url) ctx.out(`Preview: ${printable(result.preview_url)}\n`);
  if (Array.isArray(result.frozen_changed) && result.frozen_changed.length) {
    ctx.out(`Changed files the agent keeps frozen:\n${result.frozen_changed.map((p) => `  ${printable(String(p))}`).join("\n")}\n`);
  }
}

const short = (v: unknown) => (typeof v === "string" ? printable(v).slice(0, 7) : "?");

/** A push refusal's message in the builder's terms, with the next step (server strings pass through `printable`); null
 * for a code that is not the push's own (`describeError` words those). */
export function explained(code: string, message: string, f: Record<string, unknown>, project: string, host: string): Error | null {
  const text = explain(code, message, f, project, host);
  return text === null ? null : new Error(text);
}

function explain(code: string, message: string, f: Record<string, unknown>, project: string, host: string): string | null {
  const editor = `${host}/projects/${project}`;
  const head = `${printable(message)} (${printable(code)})`;
  switch (code) {
    case "stale_base":
      return `${head}. The project has a newer version (${short(f.head)}) than this folder: run kli pull ${project} to take it (it stops if you changed a file it would write over: copy your changes elsewhere, pull with --force, put them back), then push again.`;
    case "checks_failed": {
      const checks = Array.isArray(f.checks) ? (f.checks as Array<{ name?: unknown; ok?: unknown; output?: unknown }>) : [];
      const lines = checks.map((c) => {
        const out = c.ok ? "" : `\n${String(c.output ?? "").split(/\r?\n/).map((l) => `      ${printable(l)}`).join("\n")}`;
        return `  ${c.ok ? "ok    " : "FAILED"} ${printable(String(c.name))}${out}`;
      });
      return `${head}. No version was made:\n${lines.join("\n")}`;
    }
    case "schema_change_needs_agent": {
      const changes = Array.isArray(f.changes) ? (f.changes as Array<{ entity?: unknown; field?: unknown; kind?: unknown }>) : [];
      const lines = changes.map((c) => `  ${printable(String(c.entity))}${c.field ? `.${printable(String(c.field))}` : ""}: ${printable(String(c.kind))}`);
      return `${head}. A push cannot remove or retype data:\n${lines.join("\n")}\nAsk the agent for this change in the editor: ${editor}`;
    }
    case "bad_archive":
      return `${head}: ${printable(String(f.reason ?? "?"))}.`;
    case "too_large":
      return `${head}: the limit is ${Number(f.limit) || LIMITS.packedBytes} bytes.`;
    case "activation_failed":
      return `${head} at the step ${printable(String(f.step ?? "?"))}. The version is in the history; the preview keeps its last build. Push again, or see ${editor}.`;
    case "busy":
      return `${head}. A turn, a restore, a merge or another push holds the project: wait for it, then push again.`;
    case "idempotency_mismatch":
      return `${head}. Nothing was pushed; run kli push again.`;
    case "interrupted":
    case "activation_lost":
    case "not_activated":
    case "timeout":
    case "builder_failed":
      return `${head}. See ${editor}; if no version was made, push again (pull first if one was).`;
    default:
      return null;
  }
}
