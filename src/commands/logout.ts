// `kliezer logout` (hub C28 F4 AC1): removes the stored key. `KLIEZER_API_KEY`, if set, is the shell's to unset.
import { credentialsPath, removeCredentials } from "../credentials.js";
import type { Context } from "../context.js";

export async function logout(_args: string[], ctx: Context): Promise<void> {
  const removed = removeCredentials(ctx.configDir);
  ctx.out(removed ? `Signed out: removed ${credentialsPath(ctx.configDir)}.\n` : "Not signed in: no stored key.\n");
  if (ctx.env.KLIEZER_API_KEY) ctx.out("KLIEZER_API_KEY is still set in this shell; unset it to stop using that key.\n");
}
