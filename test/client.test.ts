// The HTTP client (C28-F4-CL-2; hub C28 F4 AC1, AC5 and the host and masking abuse cases). A fake `fetch` records every
// request; no test reaches the network.
import { describe, expect, it } from "vitest";
import { ApiError, assertSameHost, createClient, describeError, HostError, maskKeys, normalizeHost, printable } from "../src/client.js";
import { KEY, me } from "./fake-api.js";

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(answers: Array<() => Response>) {
  const calls: Call[] = [];
  const fn = (async (url: URL | string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const next = answers.shift();
    if (!next) throw new Error("fake fetch: no answer left");
    return next();
  }) as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const noSleep = async () => {};

describe("requests", () => {
  it("sends the key as a bearer header to the stored host's /api/v1 only, never in the URL", async () => {
    const f = fakeFetch([json(200, me())]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    await expect(client.sdk.getMe()).resolves.toMatchObject({ role: "admin" });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://app.kliezer.com/api/v1/me");
    expect(f.calls[0]!.url).not.toContain(KEY);
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(f.calls[0]!.init.redirect).toBe("manual");
  });

  it("encodes path parameters, so an id cannot leave the API base or the host", async () => {
    const f = fakeFetch([json(200, {})]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    await client.sdk.getProject({ id: "//evil.example/x?y" }).catch(() => {});
    expect(new URL(f.calls[0]!.url).origin).toBe("https://app.kliezer.com");
    expect(f.calls[0]!.url).toBe("https://app.kliezer.com/api/v1/projects/%2F%2Fevil.example%2Fx%3Fy");
  });

  it("does not follow a redirect (the key would go along)", async () => {
    const f = fakeFetch([() => new Response(null, { status: 302, headers: { location: "https://evil.example/api/v1/me" } })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    await expect(client.sdk.getMe()).rejects.toMatchObject({ code: "redirect" });
    expect(f.calls).toHaveLength(1);
  });

  it("C28-F4-CL-3: sends a push's bytes as they are with their media type, and keeps a refusal's Retry-After", async () => {
    const f = fakeFetch([json(202, { operation: "op_1" }), json(409, { code: "in_progress", message: "Still running." }, { "retry-after": "5" })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    const bytes = new Uint8Array([0x1f, 0x8b, 0, 1]);
    expect(await client.sdk.push({ id: "p_1", base: "a".repeat(40), idempotencyKey: "k-1" }, bytes)).toEqual({ operation: "op_1" });
    const headers = f.calls[0]!.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/gzip");
    expect(headers["idempotency-key"]).toBe("k-1");
    expect([...(f.calls[0]!.init.body as Uint8Array)]).toEqual([0x1f, 0x8b, 0, 1]);
    await expect(client.sdk.push({ id: "p_1", base: "a".repeat(40) }, bytes)).rejects.toMatchObject({ status: 409, code: "in_progress", retryAfter: 5 });
  });
});

describe("the host", () => {
  it("normalizes an origin and refuses paths, credentials and plain http off loopback", () => {
    expect(normalizeHost("app.kliezer.com")).toBe("https://app.kliezer.com");
    expect(normalizeHost("https://app.kliezer.com/")).toBe("https://app.kliezer.com");
    expect(normalizeHost("http://127.0.0.1:4000")).toBe("http://127.0.0.1:4000");
    expect(normalizeHost("http://localhost:4000")).toBe("http://localhost:4000");
    expect(normalizeHost("http://[::1]:4000")).toBe("http://[::1]:4000");
    expect(() => normalizeHost("http://app.kliezer.com")).toThrow(HostError);
    expect(() => normalizeHost("https://app.kliezer.com/api/v1")).toThrow(/origin only/);
    expect(() => normalizeHost("https://u:p@app.kliezer.com")).toThrow(/user name or password/);
    expect(() => normalizeHost("ftp://app.kliezer.com")).toThrow(/https/);
  });

  it("refuses to send the key to a host other than the one it was stored with (a stranger's project.json)", () => {
    expect(() => assertSameHost("https://app.kliezer.com", "https://app.kliezer.com/")).not.toThrow();
    expect(() => assertSameHost("https://app.kliezer.com", "https://kliezer.evil.example")).toThrow(
      /this project is on https:\/\/kliezer\.evil\.example but your key is for https:\/\/app\.kliezer\.com; the key is not sent there/,
    );
  });

  it("C28-F4-CL-3 (Grok P1): the refusal never tells the builder to log in to the project file's host", () => {
    let message = "";
    try {
      assertSameHost("https://app.kliezer.com", "https://kliezer.evil.example");
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toMatch(/login --host https:\/\/kliezer\.evil/);
    expect(message).toContain(".kliezer/project.json");
  });
});

describe("429 and Retry-After", () => {
  it("waits Retry-After seconds and tries again", async () => {
    const waits: number[] = [];
    const f = fakeFetch([json(429, { code: "rate_limited", message: "Slow down." }, { "retry-after": "2" }), json(200, me())]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn, sleep: async (ms) => void waits.push(ms) });
    await expect(client.sdk.getMe()).resolves.toMatchObject({ role: "admin" });
    expect(waits).toEqual([2000]);
    expect(f.calls).toHaveLength(2);
  });

  it("gives up after 3 retries with the wait in the message", async () => {
    const limited = json(429, { code: "rate_limited", message: "Slow down." }, { "retry-after": "1" });
    const f = fakeFetch([limited, limited, limited, limited]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn, sleep: noSleep });
    await expect(client.sdk.getMe()).rejects.toMatchObject({ status: 429, code: "rate_limited", message: "Slow down. (try again in 1 s)" });
    expect(f.calls).toHaveLength(4);
  });

  it("does not sleep through a Retry-After longer than a minute", async () => {
    const f = fakeFetch([json(429, { code: "rate_limited", message: "Slow down." }, { "retry-after": "600" })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn, sleep: () => Promise.reject(new Error("slept")) });
    await expect(client.sdk.getMe()).rejects.toMatchObject({ code: "rate_limited" });
  });
});

describe("refusals", () => {
  it("are ApiError with the answer's code, message and fields", async () => {
    const f = fakeFetch([json(403, { code: "forbidden_role", message: "Not allowed.", least: "admin" })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    const err = (await client.sdk.getMe().catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect({ status: err.status, code: err.code, message: err.message, fields: err.fields }).toEqual({
      status: 403,
      code: "forbidden_role",
      message: "Not allowed.",
      fields: { least: "admin" },
    });
    expect(describeError(err)).toBe("Not allowed. (forbidden_role). This needs the admin role or higher.");
  });

  it.each([
    ["terms_required", 403, /Accept the current Terms in the editor at https:\/\/app\.kliezer\.com/],
    ["out_of_credits", 402, /no credits left/],
    ["credential_invalid", 401, /kli login/],
    ["pro_required", 402, /paid plan/],
  ])("give the next step for %s", async (code, status, hint) => {
    const f = fakeFetch([json(status, { code, message: "Refused." })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    expect(describeError(await client.sdk.getMe().catch((e) => e))).toMatch(hint);
  });

  it("C50-F3-CL-1: a code the CLI has never seen shows the server's message and the code, with no next step", async () => {
    const f = fakeFetch([json(409, { code: "never_seen_before", message: "The shelf is full.", reason: "wait" })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    expect(describeError(await client.sdk.getMe().catch((e) => e))).toBe("The shelf is full. (never_seen_before)");
  });

  it("an HTML answer (a proxy page) is a clear error naming the host, for a 200 and for a refusal", async () => {
    const html = (status: number) => () => new Response("<html>Sign in to the Wi-Fi</html>", { status, headers: { "content-type": "text/html; charset=utf-8" } });
    const f = fakeFetch([html(200), html(502)]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    for (const status of [200, 502]) {
      const err = (await client.sdk.getMe().catch((e) => e)) as ApiError;
      expect(err.code).toBe("not_json");
      expect(err.message).toBe(
        `https://app.kliezer.com answered ${status} with text/html, not the API's JSON: is a proxy, a captive portal or a wrong --host in the way?`,
      );
    }
  });

  it("C28-F4-CL-3 (Codex P2): a body cut after the headers is a network failure, not not_json", async () => {
    const cut = () =>
      new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"opera')), c.error(new TypeError("terminated"))) }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    const f = fakeFetch([cut]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    await expect(client.sdk.push({ id: "p_1", base: "a".repeat(40) }, new Uint8Array([1]))).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("C28-F4-CL-3 round 1: a cut refusal, text or zip body is a network failure too", async () => {
    const cutWith = (status: number, type: string) => () =>
      new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode("{")), c.error(new TypeError("terminated"))) }), { status, headers: { "content-type": type } });
    const f = fakeFetch([cutWith(409, "application/json"), cutWith(200, "text/plain"), cutWith(200, "application/zip")]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    await expect(client.sdk.push({ id: "p_1", base: "a".repeat(40) }, new Uint8Array([1]))).rejects.toMatchObject({ status: 0, code: "network" });
    await expect(client.sdk.getFile({ id: "p_1", path: "a" })).rejects.toMatchObject({ status: 0, code: "network" });
    await expect(client.sdk.downloadCode({ id: "p_1" })).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("a network failure names the host", async () => {
    const fn = (async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    }) as typeof fetch;
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: fn });
    await expect(client.sdk.getMe()).rejects.toMatchObject({ code: "network", message: "cannot reach https://app.kliezer.com: ENOTFOUND" });
  });
});

describe("masking", () => {
  it("masks a key a server echoes in an error to its prefix", async () => {
    const f = fakeFetch([json(401, { code: "credential_invalid", message: `Unknown key ${KEY}.` })]);
    const client = createClient({ host: "https://app.kliezer.com", key: KEY, fetch: f.fn });
    const err = (await client.sdk.getMe().catch((e) => e)) as ApiError;
    expect(err.message).toBe(`Unknown key ${KEY.slice(0, 12)}….`);
    expect(err.stack).not.toContain(KEY);
    expect(describeError(err)).not.toContain(KEY);
  });

  it("maskKeys scrubs every key in a text (a --debug stack)", () => {
    const other = `kzp_${"Q".repeat(32)}`;
    const text = `Error: boom ${KEY}\n    at x (${other})`;
    expect(maskKeys(text)).toBe(`Error: boom ${KEY.slice(0, 12)}…\n    at x (kzp_QQQQQQQQ…)`);
    expect(describeError(new Error(`bad ${KEY}`))).toBe(`bad ${KEY.slice(0, 12)}…`);
  });

  it("printable drops terminal control characters from a server string", () => {
    expect(printable("Acme\u001b[2J\u0007")).toBe("Acme[2J");
  });

  it("printable masks a key split by a control character", () => {
    expect(printable(`${KEY.slice(0, 12)}\u001b${KEY.slice(12)}`)).toBe(`${KEY.slice(0, 12)}…`);
  });

  it("printable also masks a key inside a server string", () => {
    expect(printable(`Acme ${KEY}`)).toBe(`Acme ${KEY.slice(0, 12)}…`);
  });
});
