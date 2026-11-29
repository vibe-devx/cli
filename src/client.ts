// The HTTP client of the public API (contract 6, hub C28 F0/F2; F4 AC1, AC5). The key goes in the `Authorization` header
// to the host it was stored with and nowhere else: URLs are built from that host only, a redirect is never followed, and
// `assertSameHost` refuses another host (a cloned project's `.kliezer/project.json`, CL-3). A 429 waits `Retry-After`
// seconds and tries again; every other refusal is an `ApiError` with the answer's `{ code, message }`, and an answer that
// is not JSON (a proxy's HTML page) is a clear error naming the host. Messages pass through `maskKeys`.
import { createSdk, type Me, type SdkRequest, type Sdk } from "./sdk.js";

export const DEFAULT_HOST = "https://app.kliezer.com";
export const API_BASE = "/api/v1";
/** The longest `Retry-After` the client waits by itself, in seconds; a longer one is an error the builder sees. */
export const MAX_RETRY_AFTER = 60;
export const MAX_RETRIES = 3;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly host: string,
    readonly fields: Record<string, unknown> = {},
    /** The answer's `Retry-After`, in seconds (a 409 `in_progress`, a 429), or null. */
    readonly retryAfter: number | null = null,
  ) {
    super(mask(message));
  }
}

export class HostError extends Error {
  override name = "HostError";
}

/** Replaces every workspace key in `text` with its prefix (error messages, `--debug` stacks). */
export function maskKeys(text: string): string {
  return text.replace(/kzp_([0-9A-Za-z]{8})[0-9A-Za-z]{4,}/g, "kzp_$1…");
}
const mask = maskKeys;

/** An API origin: `https://host[:port]`, or plain `http` on a loopback host only (a local platform). */
export function normalizeHost(input: string): string {
  let url: URL;
  try {
    url = new URL(input.includes("://") ? input : `https://${input}`);
  } catch {
    throw new HostError(`not a host: ${mask(input)}`);
  }
  if (url.username || url.password) throw new HostError("a host must not carry a user name or password");
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new HostError(`a host is an origin only (like ${DEFAULT_HOST}), not ${mask(url.href)}`);
  }
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return url.origin;
  throw new HostError(`the API host must use https (got ${url.origin})`);
}

/** Refuses to send the stored key to any host but the one it was stored with. */
export function assertSameHost(storedHost: string, wantedHost: string): void {
  const stored = normalizeHost(storedHost);
  const wanted = normalizeHost(wantedHost);
  if (stored !== wanted) {
    throw new HostError(`this project is on ${wanted} but your key is for ${stored}; the key is not sent there. Check this folder's .kliezer/project.json, or pull the project again from ${stored}`);
  }
}

export interface ClientOptions {
  host: string;
  key: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Called with the seconds before a 429's wait, and with 0 when it is over. */
  onWait?: (seconds: number) => void;
}

export interface Client {
  host: string;
  sdk: Sdk;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createClient(opts: ClientOptions): Client {
  const host = normalizeHost(opts.host);
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? sleepReal;
  const key = opts.key;

  async function request(req: SdkRequest): Promise<unknown> {
    const url = new URL(`${API_BASE}${req.path}`, host);
    if (url.origin !== host) throw new HostError(`refusing a request outside ${host}`);
    for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    const headers: Record<string, string> = { authorization: `Bearer ${key}`, accept: accepts(req.accept), "user-agent": "kliezer-cli" };
    for (const [k, v] of Object.entries(req.headers ?? {})) if (v !== undefined) headers[k.toLowerCase()] = v;
    const raw = req.contentType !== undefined;
    if (raw && !(req.body instanceof Uint8Array)) throw new Error(`a ${req.contentType} body must be bytes`);
    const body = req.body === undefined ? undefined : raw ? new Uint8Array(req.body as Uint8Array) : JSON.stringify(req.body);
    if (body !== undefined) headers["content-type"] = raw ? req.contentType! : "application/json";

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, { method: req.method, headers, body, redirect: "manual" });
      } catch (err) {
        const cause = (err as { cause?: { code?: string; message?: string } }).cause;
        throw new ApiError(0, "network", `cannot reach ${host}: ${cause?.code ?? cause?.message ?? (err as Error).message}`, host);
      }
      if (res.status >= 300 && res.status < 400) {
        throw new ApiError(res.status, "redirect", `${host} answered a redirect (${res.status}); the CLI does not follow it with your key`, host);
      }
      if (res.status === 429 && attempt < MAX_RETRIES) {
        const wait = retryAfter(res);
        if (wait !== null && wait <= MAX_RETRY_AFTER) {
          await res.body?.cancel();
          opts.onWait?.(wait);
          await sleep(wait * 1000);
          opts.onWait?.(0);
          continue;
        }
      }
      if (res.ok) return readOk(res, req.accept, host);
      throw await refusal(res, host);
    }
  }

  return { host, sdk: createSdk({ request }) };
}

function accepts(kind: SdkRequest["accept"]): string {
  switch (kind) {
    case "text":
      return "text/plain";
    case "binary":
      return "application/zip";
    case "sse":
      return "text/event-stream";
    default:
      return "application/json";
  }
}

function retryAfter(res: Response): number | null {
  const v = res.headers.get("retry-after");
  if (v === null || !/^\d+$/.test(v.trim())) return null;
  return Number(v.trim());
}

function isJson(res: Response): boolean {
  return /^application\/(.+\+)?json\b/i.test(res.headers.get("content-type") ?? "");
}

function notJson(res: Response, host: string): ApiError {
  const type = (res.headers.get("content-type") ?? "no content type").split(";")[0];
  return new ApiError(
    res.status,
    "not_json",
    `${host} answered ${res.status} with ${type}, not the API's JSON: is a proxy, a captive portal or a wrong --host in the way?`,
    host,
  );
}

async function readOk(res: Response, accept: SdkRequest["accept"], host: string): Promise<unknown> {
  switch (accept) {
    case "none":
      await res.body?.cancel();
      return undefined;
    case "sse":
      return res;
    case "text":
      return bodyOf(res, host, () => res.text());
    case "binary":
      return new Uint8Array(await bodyOf(res, host, () => res.arrayBuffer()));
    case "json": {
      if (!isJson(res)) {
        await res.body?.cancel();
        throw notJson(res, host);
      }
      const text = await bodyOf(res, host, () => res.text());
      try {
        return JSON.parse(text);
      } catch {
        throw notJson(res, host);
      }
    }
  }
}

/** Reads a body; the connection dropping after the headers is a network failure, retried as one (a push's 202 or
 * `409 in_progress` is sent again with its key), never `not_json`. */
async function bodyOf<T>(res: Response, host: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    throw new ApiError(0, "network", `cannot reach ${host}: the answer was cut (${(err as Error).message})`, host);
  }
}

async function refusal(res: Response, host: string): Promise<ApiError> {
  if (!isJson(res)) {
    await res.body?.cancel();
    return notJson(res, host);
  }
  let text: string;
  try {
    text = await bodyOf(res, host, () => res.text());
  } catch (err) {
    return err as ApiError;
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return notJson(res, host);
  }
  const code = typeof body.code === "string" ? body.code : `http_${res.status}`;
  const message = typeof body.message === "string" ? body.message : `${host} answered ${res.status}`;
  const { code: _c, message: _m, ...fields } = body;
  const wait = retryAfter(res);
  if (res.status === 429) {
    return new ApiError(429, code, wait === null ? message : `${message} (try again in ${wait} s)`, host, fields, wait);
  }
  return new ApiError(res.status, code, message, host, fields, wait);
}

/** What a refusal means for the builder, and what to do; the platform's codes (contract 6) get a next step. */
export function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return mask(err instanceof Error ? err.message : String(err));
  const next: Record<string, string> = {
    credential_required: "Run kli login.",
    credential_invalid: "The key is unknown, revoked or expired: make a new one in the workspace settings and run kli login.",
    pro_required: "Workspace keys need a paid plan.",
    out_of_credits: "The workspace has no credits left.",
    terms_required: `Accept the current Terms in the editor at ${err.host}, then try again.`,
    capability_disabled: "The public API is off for this workspace.",
    forbidden_role: typeof err.fields.least === "string" ? `This needs the ${err.fields.least} role or higher.` : "Your role does not allow this.",
  };
  const hint = next[err.code];
  return mask(`${err.message}${err.code === "not_json" || err.code === "network" ? "" : ` (${err.code})`}${hint ? `. ${hint}` : ""}`);
}

/** A server string made safe for the terminal: control characters (escape sequences) are dropped, then a key in it is
 * masked (a server echoing a key in a name must not put it on stdout; dropping first so a control character cannot
 * split a key past the mask). */
export function printable(s: string): string {
  return maskKeys(s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""));
}

const ROLES: readonly string[] = ["owner", "admin", "editor", "viewer"] satisfies Me["role"][];

/** The `GET /me` fields the commands read, checked at run time (a stub or proxy can answer 200 JSON). */
export function isMe(me: unknown): me is Me {
  const m = me as Partial<Me> | null;
  return (
    typeof m?.role === "string" &&
    ROLES.includes(m.role) &&
    typeof m.workspace?.id === "string" &&
    (typeof m.workspace.name === "string" || m.workspace.name === null) &&
    typeof m.credential?.expires_at === "string"
  );
}

/** A workspace as the builder knows it, safe to print: its name. A personal workspace has none (`name: null`): it reads
 * "Personal", as in the editor, with its id. */
export function workspaceLabel(ws: Me["workspace"]): string {
  return printable(ws.name ?? `Personal (${ws.id})`);
}

/** The error for a 200 JSON answer that is not the document's shape. */
export function notTheApi(host: string, route: string): Error {
  return new Error(`${host} answered GET ${API_BASE}${route} with JSON that is not the API's`);
}
