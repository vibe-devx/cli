// `kliezer whoami` (hub C28 F4 AC1): the workspace, the effective role, and the key's prefix and expiry, from `GET /me`.
import { printable } from "../client.js";
import { keyPrefix } from "../credentials.js";
import { signedIn, type Context } from "../context.js";

export async function whoami(_args: string[], ctx: Context): Promise<void> {
  const { client, creds } = signedIn(ctx);
  const me = await client.sdk.getMe();
  const name = me.workspace.name === null ? me.workspace.id : `${me.workspace.name} (${me.workspace.id})`;
  const prefix = me.credential.prefix === null ? keyPrefix(creds.key) : `${me.credential.prefix}…`;
  ctx.out(
    [
      `Workspace  ${printable(name)}`,
      `Role       ${printable(me.role)}`,
      `Key        ${printable(prefix)}, expires ${printable(me.credential.expires_at)}${creds.source === "env" ? " (from KLIEZER_API_KEY)" : ""}`,
      `Host       ${client.host}`,
      "",
    ].join("\n"),
  );
}
