// The two archive formats the CLI handles (C28-F4-CL-3): it writes the gzip'd tar `kliezer push` sends (hub C28 F3's
// contract slice: regular files only, paths relative to the project root, pax records for long names) and reads the code
// zip `kliezer pull` takes binary files from (the builder's `zipEntries`: stored or deflated, no zip64, Unix modes in the
// external attributes, every file under one root folder). A zip entry that is a link, or uses anything else, is refused.
import { gzipSync, inflateRawSync } from "node:zlib";

export interface TarFile {
  path: string;
  data: Uint8Array;
  /** The executable bit is kept; every other mode is 0644. */
  executable?: boolean;
}

const BLOCK = 512;

function octal(buf: Buffer, value: number, at: number, len: number): void {
  buf.write(`${value.toString(8).padStart(len - 1, "0")}\0`, at, len, "ascii");
}

function header(name: Buffer, size: number, mode: number, type: string, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  name.copy(h, 0, 0, Math.min(100, name.length));
  octal(h, mode, 100, 8);
  octal(h, 0, 108, 8); // uid
  octal(h, 0, 116, 8); // gid
  octal(h, size, 124, 12);
  octal(h, mtime, 136, 12);
  h.write(type, 156, 1, "ascii");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  h.fill(0x20, 148, 156); // the checksum is summed with its own field as spaces
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return h;
}

/** One pax record, `<len> path=<value>\n`, where `<len>` counts the whole record including itself. */
function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bytes = Buffer.byteLength(body, "utf8");
  let len = bytes + String(bytes).length;
  if (String(len).length !== String(bytes).length) len = bytes + String(len).length;
  return Buffer.from(`${len}${body}`, "utf8");
}

const pad = (n: number) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK);

/** A tar of `files` (in the given order), then gzip'd. `mtime` (seconds) is the same on every entry. A path over the
 * 100 bytes of a ustar name goes in a pax `path` record before its header. */
export function tarGz(files: readonly TarFile[], mtime: number): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const name = Buffer.from(f.path, "utf8");
    if (name.length > 100) {
      const pax = paxRecord("path", f.path);
      parts.push(header(Buffer.from("PaxHeader"), pax.length, 0o644, "x", mtime), pax, pad(pax.length));
    }
    const data = Buffer.from(f.data.buffer, f.data.byteOffset, f.data.length);
    parts.push(header(name, data.length, f.executable ? 0o755 : 0o644, "0", mtime), data, pad(data.length));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts));
}

// ---- zip (reading) ----

export class ZipError extends Error {
  override name = "ZipError";
}

export interface ZipEntry {
  /** The path as stored, with the root folder. */
  path: string;
  data: Buffer;
}

let crcTable: Uint32Array | undefined;
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of data) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The zip's central directory (`buf` from its end record on), one record at a time. */
function* centralRecords(buf: Buffer) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError("not a zip (no end of central directory)");
  const count = buf.readUInt16LE(end + 10);
  const cdSize = buf.readUInt32LE(end + 12);
  let at = buf.readUInt32LE(end + 16);
  if (at + cdSize > end) throw new ZipError("a zip whose central directory is out of bounds");
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) throw new ZipError("a malformed central directory record");
    const nameLen = buf.readUInt16LE(at + 28);
    const record = {
      flags: buf.readUInt16LE(at + 8),
      method: buf.readUInt16LE(at + 10),
      crc: buf.readUInt32LE(at + 16),
      packed: buf.readUInt32LE(at + 20),
      size: buf.readUInt32LE(at + 24),
      madeBy: buf.readUInt16LE(at + 4) >> 8,
      external: buf.readUInt32LE(at + 38),
      local: buf.readUInt32LE(at + 42),
      path: buf.subarray(at + 46, at + 46 + nameLen).toString("utf8"),
    };
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    yield record;
  }
}

/**
 * The paths (as stored, with the root folder) of the zip's regular files whose Unix mode has an executable bit: the
 * builder writes a version's `100755` files `0755` in the external attributes (made by Unix). Read from the central
 * directory alone, nothing inflated; an entry not made by Unix, a folder or a link is never executable here.
 */
export function zipExecutables(zip: Uint8Array): Set<string> {
  const out = new Set<string>();
  for (const r of centralRecords(Buffer.from(zip.buffer, zip.byteOffset, zip.length))) {
    const mode = r.external >>> 16;
    if (r.madeBy === 3 && !r.path.endsWith("/") && (mode & 0o170000) === 0o100000 && (mode & 0o111) !== 0) out.add(r.path);
  }
  return out;
}

/**
 * The entries of a zip whose names `want` takes, read from its central directory; each is inflated to exactly its
 * stated size (never more than `maxEntryBytes`) and checked against its CRC. Folders are skipped; a link, an
 * encrypted entry, another method or a malformed record is a `ZipError`.
 */
export function readZip(zip: Uint8Array, want: (path: string) => boolean, maxEntryBytes: number): ZipEntry[] {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.length);
  const out: ZipEntry[] = [];
  for (const { flags, method, crc, packed, size, madeBy, external, local, path } of centralRecords(buf)) {
    if (path.endsWith("/")) continue;
    const type = (external >>> 16) & 0o170000;
    if (madeBy === 3 && type !== 0 && type !== 0o100000) throw new ZipError(`the zip entry ${path} is not a regular file (a link?)`);
    if (!want(path)) continue;
    if (flags & 0x1) throw new ZipError(`the zip entry ${path} is encrypted`);
    if (method !== 0 && method !== 8) throw new ZipError(`the zip entry ${path} uses method ${method}`);
    if (size > maxEntryBytes) throw new ZipError(`the zip entry ${path} is over ${maxEntryBytes} bytes`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new ZipError(`a malformed local header for ${path}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + packed > buf.length) throw new ZipError(`the zip entry ${path} is out of bounds`);
    const raw = buf.subarray(start, start + packed);
    let data: Buffer;
    try {
      data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
    } catch {
      throw new ZipError(`the zip entry ${path} does not inflate to its stated size`);
    }
    if (data.length !== size || crc32(data) !== crc) throw new ZipError(`the zip entry ${path} does not match its size or CRC`);
    out.push({ path, data });
  }
  return out;
}
