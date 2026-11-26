// `kliezer login [--host <url>]` (hub C28 F4 AC1): reads the key from `KLIEZER_API_KEY` or asks for it without echo, checks
// it with `GET /api/v1/me` on the host, and only then stores it (`src/credentials.ts`). The key is never printed.
import { parseArgs } from "node:util";
import { createClient, DEFAULT_HOST, isMe, normalizeHost, notTheApi, printable } from "../client.js";
import { assertKeyForm, credentialsPath, keyPrefix, saveCredentials } from "../credentials.js";
import type { Context } from "../context.js";

export async function login(args: string[], ctx: Context): Promise<void> {
  const { values } = parseArgs({ args, options: { host: { type: "string" } }, strict: true });
  const host = normalizeHost(values.host ?? (ctx.env.KLIEZER_HOST || DEFAULT_HOST));
  const fromEnv = ctx.env.KLIEZER_API_KEY;
  const key = fromEnv ? fromEnv : (await ctx.readSecret(`Workspace key for ${host} (input hidden): `)).trim();
  assertKeyForm(key, fromEnv ? "KLIEZER_API_KEY" : "the key");
  const me = await createClient({ host, key, fetch: ctx.fetch, sleep: ctx.sleep }).sdk.getMe();
  if (!isMe(me)) throw new Error(`${notTheApi(host, "/me").message}: the key was not saved`);
  saveCredentials(ctx.configDir, { host, key });
  const workspace = printable(me.workspace.name ?? me.workspace.id);
  ctx.out(`Signed in to ${workspace} on ${host} as ${printable(me.role)} (key ${keyPrefix(key)}). Saved to ${credentialsPath(ctx.configDir)}.\n`);
}

/** Hidden input on a TTY (raw mode, no echo); the first line of stdin when it is piped. */
export async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let text = "";
    for await (const chunk of stdin) {
      text += String(chunk);
      if (text.includes("\n")) break;
    }
    return text.split(/\r?\n/)[0] ?? "";
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let value = "";
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n") {
            stdin.off("data", onData);
            return resolve(value);
          }
          if (ch === "\u0003" || ch === "\u0004") {
            stdin.off("data", onData);
            return reject(new Error("cancelled"));
          }
          if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
          else if (ch >= " ") value += ch;
        }
      };
      stdin.on("data", onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write("\n");
  }
}
