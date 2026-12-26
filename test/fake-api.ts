// A fake public API built from the pinned document (C28-F4-CL-2): it answers only the document's routes, under
// `/api/v1`, and checks every JSON answer a test gives it against that route's 2xx schema, so a test cannot pass on a
// shape the platform does not send. Listens on 127.0.0.1 with a random port; records each request it saw.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { deflateRawSync, gunzipSync } from "node:zlib";
import { crc32 } from "../src/archive.js";
import type { Context } from "../src/context.js";

type Schema = Record<string, unknown>;
interface Op {
  operationId: string;
  responses: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}
interface Doc {
  paths: Record<string, Record<string, Op>>;
  components: { schemas: Record<string, Schema> };
}

export const doc = JSON.parse(readFileSync(new URL("../contracts/public-api.json", import.meta.url), "utf8")) as Doc;

/** Errors in `value` against `schema` (the subset the document uses); empty when it fits. */
export function validate(value: unknown, schema: Schema | undefined, at = "$"): string[] {
  if (!schema) return [];
  if (typeof schema.$ref === "string") return validate(value, doc.components.schemas[schema.$ref.split("/").pop()!], at);
  if (Array.isArray(schema.oneOf)) {
    return (schema.oneOf as Schema[]).some((s) => validate(value, s, at).length === 0) ? [] : [`${at}: fits no oneOf branch`];
  }
  if (Array.isArray(schema.allOf)) return (schema.allOf as Schema[]).flatMap((s) => validate(value, s, at));
  const types = Array.isArray(schema.type) ? (schema.type as string[]) : schema.type ? [schema.type as string] : [];
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (types.length && !types.some((t) => t === actual || (t === "integer" && Number.isInteger(value)))) {
    return [`${at}: ${actual}, not ${types.join("|")}`];
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return [`${at}: ${JSON.stringify(value)} not in enum`];
  if (actual === "string" && typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value as string)) {
    return [`${at}: does not match ${schema.pattern}`];
  }
  if (actual === "array") return (value as unknown[]).flatMap((v, i) => validate(v, schema.items as Schema, `${at}[${i}]`));
  if (actual === "object" && schema.properties) {
    const obj = value as Record<string, unknown>;
    const errs = ((schema.required as string[]) ?? []).filter((k) => !(k in obj)).map((k) => `${at}.${k}: missing`);
    for (const [k, s] of Object.entries(schema.properties as Record<string, Schema>)) {
      if (k in obj) errs.push(...validate(obj[k], s, `${at}.${k}`));
    }
    return errs;
  }
  return [];
}

export interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  /** The request's body as received. */
  body: Buffer;
}

export interface Answer {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  /** Send `json` even when it does not fit the document (a stub or proxy answering 200). */
  raw?: boolean;
  /** Bytes sent as `application/zip` (the code zip). */
  zip?: Uint8Array;
  /** Drop the connection without an answer (a network failure after the request arrived). */
  drop?: boolean;
  /** Send a 202's headers and part of its JSON, then drop the connection. */
  cut?: boolean;
}

export type Handler = (req: { query: URLSearchParams; params: Record<string, string>; seen: Seen }) => Answer;

const routes = Object.entries(doc.paths).flatMap(([path, ops]) =>
  Object.entries(ops).map(([method, op]) => ({
    method: method.toUpperCase(),
    op,
    names: [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!),
    re: new RegExp(`^/api/v1${path.replace(/\{\w+\}/g, "([^/]+)").replace(/\./g, "\\.")}$`),
  })),
);

export interface FakeApi {
  host: string;
  seen: Seen[];
  close(): Promise<void>;
}

/** Starts the fake with handlers by operationId; `key` is the only bearer it accepts (401 credential_invalid else). */
export async function startFakeApi(key: string, handlers: Record<string, Handler>): Promise<FakeApi> {
  const seen: Seen[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const s: Seen = { method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers, body: Buffer.concat(chunks) };
    seen.push(s);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const route = routes.find((r) => r.method === s.method && r.re.test(url.pathname));
    if (!route) return send(404, { code: "not_found", message: "no such route" });
    if (req.headers.authorization !== `Bearer ${key}`) return send(401, { code: "credential_invalid", message: "Invalid credential." });
    const handler = handlers[route.op.operationId];
    if (!handler) return send(500, { message: `fake: no handler for ${route.op.operationId}` });
    const m = route.re.exec(url.pathname)!;
    const params = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]));
    const answer = handler({ query: url.searchParams, params, seen: s });
    const status = answer.status ?? 200;
    if (answer.drop) return void req.socket.destroy();
    if (answer.cut) {
      res.writeHead(202, { "content-type": "application/json", "content-length": "100" });
      res.write('{"opera');
      return void setTimeout(() => req.socket.destroy(), 20);
    }
    if (answer.zip !== undefined) {
      res.writeHead(status, { "content-type": "application/zip", ...answer.headers });
      return res.end(answer.zip);
    }
    if (answer.text !== undefined) {
      res.writeHead(status, { "content-type": "text/plain", ...answer.headers });
      return res.end(answer.text);
    }
    if (status >= 200 && status < 300 && !answer.raw) {
      const schema = route.op.responses[String(status)]?.content?.["application/json"]?.schema;
      const errors = validate(answer.json, schema);
      if (errors.length) return send(500, { message: `fake: answer does not fit the document: ${errors.join("; ")}` });
    }
    send(status, answer.json, answer.headers);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    host: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export const KEY = `kzp_${"A1b2C3d4".repeat(4)}`;

export function me(overrides: { role?: string; name?: string | null } = {}) {
  return {
    builder: { id: "b_1", email: "maker@example.test" },
    workspace: { id: "w_1", name: overrides.name === undefined ? "Acme" : overrides.name },
    role: overrides.role ?? "admin",
    credential: { kind: "key", id: "k_1", prefix: KEY.slice(0, 12), expires_at: "2027-01-01T00:00:00.000Z" },
  };
}

export function project(id: string, name: string) {
  return {
    id,
    name,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-02T00:00:00.000Z",
    status: "idle",
    head_version: "a".repeat(40),
    preview_url: null,
    published_url: null,
    staging: false,
  };
}

// ---- pull and push (C28-F4-CL-3) ----

/** A zip as the builder's export writes it (stored or deflated, Unix modes: `mode`, 0644 when absent); `link` marks an
 * entry as a symlink. */
export function makeZip(entries: Array<{ path: string; data: Buffer | string; link?: boolean; badCrc?: boolean; mode?: number }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const name = Buffer.from(e.path, "utf8");
    const deflated = deflateRawSync(data);
    const method = deflated.length < data.length ? 8 : 0;
    const body = method === 8 ? deflated : data;
    const crc = (crc32(data) ^ (e.badCrc ? 1 : 0)) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE((((e.link ? 0o120000 : 0o100000) | (e.mode ?? 0o644)) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(cd, name);
    offset += local.length + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

/** The files of a gzip'd tar, read independently of `src/archive.ts` (ustar names and pax `path` records). */
export function readTarGz(gz: Buffer): Map<string, { data: Buffer; mode: number; type: string }> {
  const tar = gunzipSync(gz);
  const out = new Map<string, { data: Buffer; mode: number; type: string }>();
  let at = 0;
  let paxPath: string | undefined;
  while (at + 512 <= tar.length) {
    const h = tar.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const str = (from: number, len: number) => h.subarray(from, from + len).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 12).trim(), 8);
    const type = str(156, 1) || "0";
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 0x20 : b), 0);
    if (sum !== parseInt(str(148, 8).trim(), 8)) throw new Error(`bad tar checksum at ${at}`);
    const data = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString("utf8"))?.[1];
      continue;
    }
    out.set(paxPath ?? str(0, 100), { data: Buffer.from(data), mode: parseInt(str(100, 8).trim(), 8), type });
    paxPath = undefined;
  }
  return out;
}

export interface TestRun {
  ctx: Context;
  out: string[];
  err: string[];
  sleeps: number[];
}

/** A command's context against the fake: the key from the environment, no real config directory, no real sleeping. */
export function testContext(cwd: string, host: string, opts: { now?: () => number } = {}): TestRun {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const ctx: Context = {
    env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: host },
    cwd,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    configDir: join(cwd, ".no-config"),
    fetch,
    sleep: async (ms) => void sleeps.push(ms),
    readSecret: async () => "",
    ask: async () => {
      throw new Error("fake: no question expected");
    },
    spawn: () => {
      throw new Error("fake: no program expected");
    },
    onInterrupt: () => () => {},
    now: opts.now,
  };
  return { ctx, out, err, sleeps };
}
