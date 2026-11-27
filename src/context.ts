// What a command runs with (C28-F4-CL-2): the environment, output, the config directory and the network, so a test passes
// fakes and no command reads the real `~/.config` or calls a live API. The bin builds the real one (`defaultContext`).
import { createClient, type Client } from "./client.js";
import { CredentialsError, defaultConfigDir, resolveCredentials, type Resolved } from "./credentials.js";

export interface Context {
  env: NodeJS.ProcessEnv;
  /** The folder relative paths (`pull`'s and `push`'s `dir`) start from. */
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  configDir: string;
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** The clock (ms), faked by tests; `Date.now` when absent. */
  now?: () => number;
  /** Reads a secret without echoing it (a TTY), or the first line of piped stdin. */
  readSecret: (prompt: string) => Promise<string>;
}

export function defaultContext(readSecret: Context["readSecret"]): Context {
  return {
    env: process.env,
    cwd: process.cwd(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    configDir: defaultConfigDir(),
    fetch,
    readSecret,
  };
}

/** The signed-in client: `KLIEZER_API_KEY` or the stored key, on the host it belongs to. */
export function signedIn(ctx: Context): { client: Client; creds: Resolved } {
  const creds = resolveCredentials(ctx.env, ctx.configDir);
  if (!creds) throw new CredentialsError("not signed in: run kliezer login, or set KLIEZER_API_KEY");
  return { client: createClient({ host: creds.host, key: creds.key, fetch: ctx.fetch, sleep: ctx.sleep }), creds };
}
