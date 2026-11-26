// A fake public API built from the pinned document (C28-F4-CL-2): it answers only the document's routes, under
// `/api/v1`, and checks every JSON answer a test gives it against that route's 2xx schema, so a test cannot pass on a
// shape the platform does not send. Listens on 127.0.0.1 with a random port; records each request it saw.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";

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
}

export interface Answer {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  /** Send `json` even when it does not fit the document (a stub or proxy answering 200). */
  raw?: boolean;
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
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const s: Seen = { method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers };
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

export function me(overrides: Partial<Record<"role" | "name", string>> = {}) {
  return {
    builder: { id: "b_1", email: "maker@example.test" },
    workspace: { id: "w_1", name: overrides.name ?? "Acme" },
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
  };
}
