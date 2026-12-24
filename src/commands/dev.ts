// `kliezer dev [<project> [dir]]` (C28-F4-CL-4; hub C28 F4 AC4, D8): the app on the builder's machine against the same
// runtime app the editor's preview uses. Without arguments the current folder is the pulled project; with a project it
// is `dir` (default: `pull`'s folder), pulled first when it is not that project's pull yet. An Admin key is asked
// whether to allow local development (the project's `local_dev`: the runtime then takes http://localhost:5173); a key
// below Admin is told what to ask an Admin. Then `npm install` and Vite on port 5173 (strict: another port is not an
// allowed origin) with `VITE_API_URL` set to the runtime URL the code zip's `.env` names. The programs never get the
// key (`KLIEZER_*` is taken out of their environment). Ctrl-C stops Vite and `dev` with it.
import { resolve } from "node:path";
import { readZip, ZipError } from "../archive.js";
import { assertSameHost, isMe, notTheApi, printable, workspaceLabel } from "../client.js";
import { signedIn, type Context } from "../context.js";
import { findProject } from "../find-project.js";
import { noteInstall } from "../note-install.js";
import { readProjectFile, type ProjectFile } from "../project-file.js";
import { folderName, pullProject } from "../pull-project.js";
import { TreeError } from "../tree.js";

const USAGE = "usage: kli dev [<project> [dir]]";
/** The one origin `local_dev` allows (D8). */
export const DEV_PORT = 5173;
const DEV_ORIGIN = `http://localhost:${DEV_PORT}`;

const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** The runtime URL from the export's `.env` (`VITE_API_URL=…`, the builder's `envFile`): https, or http on loopback. */
export function runtimeUrl(env: string): string | null {
  const m = /^VITE_API_URL=(.*)$/m.exec(env);
  if (!m) return null;
  let url: URL;
  try {
    url = new URL(m[1]!.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) return null;
  return url.href.replace(/\/$/, "");
}

/** The programs' environment: the user's, without any `KLIEZER_` variable (the key), with the app's settings. */
function childEnv(env: NodeJS.ProcessEnv, apiUrl: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!k.toUpperCase().startsWith("KLIEZER_")) out[k] = v;
  // The export's `.npmrc` (the builder's EXPORT_NPMRC) is not in the version: the same setting, for `npm install`.
  return { ...out, VITE_API_URL: apiUrl, npm_config_legacy_peer_deps: "true" };
}

export async function dev(args: string[], ctx: Context): Promise<void> {
  if (args.length > 2 || args.some((a) => a.startsWith("-"))) throw new Error(USAGE);
  const { client } = signedIn(ctx);
  const sdk = client.sdk;
  const mine = (root: string, id: string) => {
    const pf = readProjectFile(root);
    return pf && pf.project_id === id && pf.host === client.host ? pf : null;
  };

  // The folder: this one, or the project's (pulled when it is not its pull yet).
  let root: string;
  let pf: ProjectFile | null;
  let project: Awaited<ReturnType<typeof sdk.getProject>> | undefined;
  // The pull's code zip, of the version it wrote: the .env below comes from it, not a second download.
  let zip: Uint8Array | undefined;
  if (args.length === 0) {
    root = ctx.cwd;
    pf = readProjectFile(root);
    if (!pf) throw new TreeError(`${root} is not a pulled project (no .kliezer/project.json): run kli dev <project> to pull it and run it`);
  } else {
    project = await findProject(client, args[0]!);
    root = resolve(ctx.cwd, args[1] ?? folderName(project.name, project.id));
    pf = mine(root, project.id);
    if (!pf) {
      ({ zip } = await pullProject(ctx, client, project, root, { force: false }));
      pf = mine(root, project.id);
      if (!pf) throw new TreeError(`${root} has no .kliezer/project.json after the pull`);
    }
  }
  assertSameHost(client.host, pf.host);
  const id = pf.project_id;
  project ??= await sdk.getProject({ id });
  if (typeof project?.id !== "string" || typeof project.name !== "string") throw notTheApi(client.host, `/projects/${id}`);
  const name = printable(project.name);
  const editor = `${client.host}/projects/${id}`;

  // Local development: an Admin's setting (D8).
  const me = await sdk.getMe();
  if (!isMe(me)) throw notTheApi(client.host, "/me");
  if (me.role === "owner" || me.role === "admin") {
    const answer = await ctx.ask(`Allow local development on ${name}? Then ${DEV_ORIGIN} on any computer may use the app's backend and its real data. [y/N] `);
    if (/^\s*y(es)?\s*$/i.test(answer)) {
      const set = await sdk.setLocalDev({ id }, { on: true });
      if (set?.on !== true) throw notTheApi(client.host, `/projects/${id}/local-dev`);
      ctx.out(`Local development is on for ${name} (turn it off in the project's settings: ${editor}).\n`);
    } else {
      ctx.out(`Local development left as it is: if it is off, the app's backend refuses ${DEV_ORIGIN}.\n`);
    }
  } else {
    const workspace = workspaceLabel(me.workspace);
    ctx.out(
      `Your key's role is ${printable(me.role)}: only an Admin can allow local development. If it is off, the app's backend refuses ${DEV_ORIGIN}: ` +
        `ask an Admin of ${workspace} to turn on "Local development" in the project's settings (${editor}), or to run kli dev once with an Admin key.\n`,
    );
  }

  // The runtime URL, as the export writes it.
  zip ??= await sdk.downloadCode({ id, version: pf.base_version });
  let env: string | undefined;
  try {
    const [entry] = readZip(zip, (p) => /^[^/]+\/\.env$/.test(p), 64 * 1024);
    env = entry?.data.toString("utf8");
  } catch (err) {
    if (err instanceof ZipError) throw new Error(`the code zip was refused: ${printable(err.message)}`);
    throw err;
  }
  const apiUrl = env === undefined ? null : runtimeUrl(env);
  if (!apiUrl) throw new Error(`the code zip of ${name} names no runtime URL (VITE_API_URL in its .env) that dev can use`);
  ctx.out(`Data: ${name}'s own backend at ${printable(apiUrl)}, the same data the editor's preview uses.\n`);

  // npm install, then Vite; Ctrl-C stops whichever runs.
  const run = async (what: string, command: string, argv: string[]): Promise<{ code: number | null; stopped: boolean }> => {
    const child = ctx.spawn(command, argv, { cwd: root, env: childEnv(ctx.env, apiUrl) });
    let stopped = false;
    const off = ctx.onInterrupt(() => {
      stopped = true;
      child.kill("SIGINT");
    });
    try {
      const { code, signal } = await child.exited;
      // The terminal's Ctrl-C reaches the program too, and it may end before the handler above runs: SIGINT, SIGTERM or
      // 130 (128 + SIGINT, npm's) is a stop as well. Any other signal (SIGKILL: the OS) or code is an error.
      if (signal === "SIGINT" || signal === "SIGTERM" || code === 130) stopped = true;
      if (!stopped && code !== 0) throw new Error(`${what} stopped with ${signal ? `the signal ${signal}` : `exit code ${code}`}`);
      return { code, stopped };
    } finally {
      off();
    }
  };
  ctx.out(`Running npm install in ${root}…\n`);
  const installed = noteInstall(root, pf);
  if ((await run("npm install", "npm", ["install"]).finally(installed)).stopped) return void ctx.out("Stopped.\n");
  ctx.out(`Starting Vite on ${DEV_ORIGIN} (Ctrl-C stops it)…\n`);
  await run("Vite", "npm", ["exec", "--no", "--", "vite", "--port", String(DEV_PORT), "--strictPort"]);
  ctx.out("Stopped.\n");
}
