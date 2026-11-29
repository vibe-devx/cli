// What a command runs with (C28-F4-CL-2): the environment, output, the config directory, the network and (C28-F4-CL-4)
// the processes `dev` starts, so a test passes fakes and no command reads the real `~/.config`, calls a live API or
// starts a program. The bin builds the real one (`defaultContext`).
import { spawn as spawnChild } from "node:child_process";
import { createInterface } from "node:readline";
import { createClient, type Client } from "./client.js";
import { CredentialsError, defaultConfigDir, resolveCredentials, type Resolved } from "./credentials.js";

export interface Context {
  env: NodeJS.ProcessEnv;
  /** The folder relative paths (`pull`'s and `push`'s `dir`) start from. */
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Rewrites the one status line of a terminal ("" clears it); absent when stderr is not one, so piped runs stay quiet. */
  status?: (text: string) => void;
  configDir: string;
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** The clock (ms), faked by tests; `Date.now` when absent. */
  now?: () => number;
  /** Reads a secret without echoing it (a TTY), or the first line of piped stdin. */
  readSecret: (prompt: string) => Promise<string>;
  /** Asks a question on stderr and reads one line of stdin ("" when stdin ends). */
  ask: (prompt: string) => Promise<string>;
  /** Runs a program with the terminal's stdin and output (`kliezer dev`'s npm and Vite). */
  spawn: (command: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => Child;
  /** Calls `handler` on Ctrl-C (SIGINT) or SIGTERM, instead of exiting, until the returned function is called. */
  onInterrupt: (handler: () => void) => () => void;
}

/** How a program ended: its exit code, or the signal that ended it. */
export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface Child {
  exited: Promise<Exit>;
  kill: (signal: NodeJS.Signals) => void;
}

/** `Context.status` on a stream: one line, rewritten in place; undefined when the stream is not a terminal. */
export function statusLine(stream: { isTTY?: boolean; write: (text: string) => unknown }): Context["status"] {
  return stream.isTTY ? (text) => void stream.write(`\r\u001b[2K${text}`) : undefined;
}

function ask(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY === true });
    let answered = false;
    rl.on("close", () => answered || resolve(""));
    rl.question(prompt, (line) => {
      answered = true;
      rl.close();
      resolve(line);
    });
  });
}

function spawn(command: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Child {
  // Windows runs `npm` as `npm.cmd`, which Node 20 starts only through the shell; the arguments are the CLI's own.
  const child = spawnChild(command, args, { cwd: opts.cwd, env: opts.env, stdio: "inherit", shell: process.platform === "win32" });
  return {
    exited: new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    }),
    // On Windows `kill` would end only the shell around npm, leaving Vite on its port: end the whole tree there.
    kill: (signal) =>
      void (process.platform === "win32" && child.pid !== undefined
        ? spawnChild("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }).once("error", () => child.kill(signal))
        : child.kill(signal)),
  };
}

function onInterrupt(handler: () => void): () => void {
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}

export function defaultContext(readSecret: Context["readSecret"]): Context {
  return {
    env: process.env,
    cwd: process.cwd(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    status: statusLine(process.stderr),
    configDir: defaultConfigDir(),
    fetch,
    readSecret,
    ask,
    spawn,
    onInterrupt,
  };
}

/** The signed-in client: `KLIEZER_API_KEY` or the stored key, on the host it belongs to. */
export function signedIn(ctx: Context): { client: Client; creds: Resolved } {
  const creds = resolveCredentials(ctx.env, ctx.configDir);
  if (!creds) throw new CredentialsError("not signed in: run kli login, or set KLIEZER_API_KEY");
  const onWait = (seconds: number) => ctx.status?.(seconds ? `Waiting ${seconds} s for the API's rate limit…` : "");
  return { client: createClient({ host: creds.host, key: creds.key, fetch: ctx.fetch, sleep: ctx.sleep, onWait }), creds };
}
