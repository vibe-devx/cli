#!/usr/bin/env node
// Pins the platform's public API document (contract 6, hub C28 F0/F2) and generates `src/sdk.ts` from it (C28-F4-CL-2,
// AC5). The document has no version of its own that changes with it, so the pin is the SHA-256 of its canonical JSON
// (`JSON.stringify(doc, null, 2)` plus a newline), written into `src/sdk.ts` as `CONTRACT_SHA256`.
//
//   node scripts/pin.mjs <path-or-url>          copy the document to contracts/public-api.json and regenerate src/sdk.ts
//   node scripts/pin.mjs --check <path-or-url>  exit 1 when the source differs from the pinned document, 2 when it
//                                               cannot be read (a missing file, a non-2xx answer, not JSON, no PIN_TOKEN)
//   node scripts/pin.mjs --verify [--root <dir>] exit 1 when src/sdk.ts is not what this script generates from the pin
//
// The source is the platform's `contracts/fixtures/v1/public-api.json` (a path, or its GitHub API contents URL with
// PIN_TOKEN, as `.github/workflows/fixtures-check.yml` reads it) or a server's `GET /api/v1/openapi.json`.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOC = "contracts/public-api.json";
const SDK = "src/sdk.ts";

export function canonical(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// The nightly `fixtures-check` reads the platform's private repo through the GitHub API with PIN_TOKEN (contents: read).
// The token goes to that host only, never to a server's openapi.json. In CI a GitHub API source without it is red: an
// unauthenticated read of a private repo answers 404, which must never be taken for the document.
const GITHUB_API = "api.github.com";

async function readSource(source) {
  if (!/^https?:\/\//.test(source)) return JSON.parse(readFileSync(source, "utf8"));
  const url = new URL(source);
  const headers = {};
  if (url.protocol === "https:" && url.host === GITHUB_API) {
    const token = process.env.PIN_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;
    else if (process.env.CI || process.env.GITHUB_ACTIONS) throw new Error(`PIN_TOKEN is not set (a token with contents: read on the platform's repo)`);
    headers.Accept = "application/vnd.github.raw+json";
    headers["X-GitHub-Api-Version"] = "2022-11-28";
    headers["User-Agent"] = "kliezer-cli-pin";
  }
  const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(await res.text());
}

// ---- JSON Schema (the subset the document uses) → TypeScript ----

// A schema named like a global (`Error`) would shadow it for every importer: such names get a `Body` suffix.
const GLOBALS = new Set(["Error", "Request", "Response", "Record", "Array", "Object"]);
const typeName = (n) => (GLOBALS.has(n) ? `${n}Body` : n);
const name = (ref) => typeName(ref.split("/").pop());
const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));

function tsType(s, pad = "") {
  if (!s || s === true) return "unknown";
  if (s.$ref) return name(s.$ref);
  if (s.oneOf || s.anyOf) return (s.oneOf ?? s.anyOf).map((x) => tsType(x, pad)).join(" | ");
  if (s.allOf) {
    const rest = { ...s };
    delete rest.allOf;
    const parts = s.allOf.map((x) => tsType(x, pad));
    if (rest.properties) parts.push(tsType(rest, pad));
    return parts.join(" & ");
  }
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : s.properties ? ["object"] : [];
  if (s.enum) {
    const values = s.enum.map((v) => JSON.stringify(v));
    if (types.includes("null") && !s.enum.includes(null)) values.push("null");
    return values.join(" | ");
  }
  if (types.length === 0) return "unknown";
  return types.map((t) => one(t, s, pad)).join(" | ");
}

function one(t, s, pad) {
  switch (t) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `Array<${tsType(s.items, pad)}>`;
    case "object": {
      if (!s.properties) return "Record<string, unknown>";
      const required = new Set(s.required ?? []);
      const inner = `${pad}  `;
      const lines = Object.entries(s.properties).map(([k, v]) => `${inner}${key(k)}${required.has(k) ? "" : "?"}: ${tsType(v, inner)};`);
      if (s.additionalProperties === true) lines.push(`${inner}[field: string]: unknown;`);
      return `{\n${lines.join("\n")}\n${pad}}`;
    }
    default:
      throw new Error(`pin: unsupported schema type ${t}`);
  }
}

// ---- operations ----

const camel = (s) => s.replace(/[-_](\w)/g, (_, c) => c.toUpperCase());

function answer(op) {
  const ok = Object.entries(op.responses).find(([code]) => /^2\d\d$/.test(code));
  if (!ok) throw new Error(`pin: ${op.operationId} has no 2xx answer`);
  const [code, res] = ok;
  if (code === "204" || !res.content) return { accept: "none", type: "void" };
  const [ct, media] = Object.entries(res.content)[0];
  if (ct === "application/json") return { accept: "json", type: tsType(media.schema, "    ") };
  if (ct === "text/event-stream") return { accept: "sse", type: "Response" };
  if (ct.startsWith("text/")) return { accept: "text", type: "string" };
  return { accept: "binary", type: "Uint8Array" };
}

function operation(path, method, op) {
  const params = op.parameters ?? [];
  const fields = params.map((p) => `${key(p.in === "path" ? p.name : camel(p.name.toLowerCase()))}${p.required || p.in === "path" ? "" : "?"}: ${tsType(p.schema, "    ")}`);
  const allOptional = params.every((p) => !p.required && p.in !== "path");
  const args = [];
  if (params.length) args.push(`params: { ${fields.join("; ")} }${allOptional ? " = {}" : ""}`);
  const content = op.requestBody?.content ?? {};
  const body = content["application/json"]?.schema;
  // A body of another media type (the push's `application/gzip`) is bytes, sent as they are with that type.
  const rawType = body ? undefined : Object.keys(content)[0];
  if (body) args.push(`body: ${tsType(body, "    ")}`);
  else if (rawType) args.push("body: Uint8Array");
  const pathExpr = "`" + path.replace(/\{(\w+)\}/g, (_, p) => "${encodeURIComponent(params." + p + ")}") + "`";
  const query = params.filter((p) => p.in === "query").map((p) => `${key(p.name)}: params.${camel(p.name.toLowerCase())}`);
  const headers = params.filter((p) => p.in === "header").map((p) => `${JSON.stringify(p.name)}: params.${camel(p.name.toLowerCase())}`);
  const { accept, type } = answer(op);
  const req = [`method: ${JSON.stringify(method.toUpperCase())}`, `path: ${pathExpr}`, `accept: ${JSON.stringify(accept)}`];
  if (query.length) req.push(`query: { ${query.join(", ")} }`);
  if (headers.length) req.push(`headers: { ${headers.join(", ")} }`);
  if (body) req.push("body");
  else if (rawType) req.push(`contentType: ${JSON.stringify(rawType)}`, "body");
  const doc = op.summary ? `    /** ${op.summary.replace(/\*\//g, "*\\/")} */\n` : "";
  return `${doc}    ${op.operationId}: (${args.join(", ")}): Promise<${type}> =>\n      transport.request({ ${req.join(", ")} }) as Promise<${type}>,`;
}

export function generate(doc, hash) {
  const out = [
    "// Generated by scripts/pin.mjs from contracts/public-api.json — do not edit. Re-pin: node scripts/pin.mjs <source>.",
    "/* eslint-disable */",
    "",
    `/** SHA-256 of the pinned document's canonical JSON. */`,
    `export const CONTRACT_SHA256 = ${JSON.stringify(hash)};`,
    "",
  ];
  for (const [n, s] of Object.entries(doc.components?.schemas ?? {})) out.push(`export type ${typeName(n)} = ${tsType(s)};`, "");
  out.push(
    "/** One request as the SDK describes it; `accept` says how the 2xx answer is read. */",
    "export interface SdkRequest {",
    '  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";',
    "  /** Below the API base (`/api/v1`), path parameters already encoded. */",
    "  path: string;",
    '  accept: "json" | "text" | "binary" | "sse" | "none";',
    "  query?: Record<string, string | undefined>;",
    "  headers?: Record<string, string | undefined>;",
    "  /** JSON, or bytes (`Uint8Array`) when `contentType` names their media type. */",
    "  body?: unknown;",
    "  contentType?: string;",
    "}",
    "",
    "export interface Transport {",
    "  request(req: SdkRequest): Promise<unknown>;",
    "}",
    "",
    "export function createSdk(transport: Transport) {",
    "  return {",
  );
  for (const [path, ops] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(ops)) out.push(operation(path, method, op));
  }
  out.push("  };", "}", "", "export type Sdk = ReturnType<typeof createSdk>;", "");
  return out.join("\n");
}

// ---- CLI ----

async function main(argv) {
  const rootAt = argv.indexOf("--root");
  const root = rootAt >= 0 ? resolve(argv[rootAt + 1]) : fileURLToPath(new URL("..", import.meta.url));
  const args = rootAt >= 0 ? [...argv.slice(0, rootAt), ...argv.slice(rootAt + 2)] : argv;
  if (args[0] === "--verify") {
    const text = readFileSync(join(root, DOC), "utf8");
    const doc = JSON.parse(text);
    if (text !== canonical(doc)) return fail(`${DOC} is not canonical: re-pin with node scripts/pin.mjs <source>`);
    if (readFileSync(join(root, SDK), "utf8") !== generate(doc, sha256(text))) {
      return fail(`${SDK} is not generated from ${DOC}: run node scripts/pin.mjs ${DOC}`);
    }
    process.stdout.write(`pin: ${SDK} matches ${DOC} (sha256 ${sha256(text)})\n`);
    return;
  }
  const check = args[0] === "--check";
  const source = check ? args[1] : args[0];
  if (!source) return fail("usage: node scripts/pin.mjs [--check] <path-or-url> | --verify [--root <dir>]");
  let text;
  try {
    text = canonical(await readSource(source));
  } catch (e) {
    process.stderr.write(`pin: cannot read ${source}: ${e instanceof Error ? e.message : e}\n`);
    process.exitCode = 2;
    return;
  }
  if (check) {
    const pinned = readFileSync(join(root, DOC), "utf8");
    if (pinned !== text) return fail(`${source} differs from the pinned ${DOC} (${sha256(pinned)} → ${sha256(text)}): re-pin with node scripts/pin.mjs ${source}`);
    process.stdout.write(`pin: ${source} matches the pin (sha256 ${sha256(text)})\n`);
    return;
  }
  writeFileSync(join(root, DOC), text);
  writeFileSync(join(root, SDK), generate(JSON.parse(text), sha256(text)));
  process.stdout.write(`pin: ${DOC} and ${SDK} at sha256 ${sha256(text)}\n`);
}

function fail(message) {
  process.stderr.write(`pin: ${message}\n`);
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
