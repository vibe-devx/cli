// `kliezer whoami` (hub C28 F4 AC1): the workspace, the effective role and the key's expiry from `GET /me`; the prefix is
// cut from the key itself, never taken from the answer.
import { isMe, notTheApi, printable, workspaceLabel } from "../client.js";
import { keyPrefix } from "../credentials.js";
import { signedIn, type Context } from "../context.js";

export async function whoami(_args: string[], ctx: Context): Promise<void> {
  const { client, creds } = signedIn(ctx);
  const me = await client.sdk.getMe();
  if (!isMe(me)) throw notTheApi(client.host, "/me");
  const { id, name } = me.workspace;
  const workspace = name === null ? workspaceLabel(me.workspace) : printable(`${name} (${id})`);
  ctx.out(
    [
      `Workspace  ${workspace}`,
      `Role       ${printable(me.role)}`,
      `Key        ${keyPrefix(creds.key)}, expires ${printable(me.credential.expires_at)}${creds.source === "env" ? " (from KLIEZER_API_KEY)" : ""}`,
      `Host       ${client.host}`,
      "",
    ].join("\n"),
  );
}
