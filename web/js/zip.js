/* Quickcli.ps - ZIP files (store method, no compression: video and sound are compressed already).
 * Writing never copies the media in memory: the archive is a Blob made of the original Blobs. */
let table = null;
function crcTable() {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return table;
}
async function crc32(blob) {
  const t = crcTable();
  let c = 0xffffffff;
  const CH = 8 << 20;
  for (let o = 0; o < blob.size; o += CH) {
    const b = new Uint8Array(await blob.slice(o, o + CH).arrayBuffer());
    for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 255] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
const enc = new TextEncoder();

/** files: [{name, data: Blob|string|Uint8Array}] -> Blob (application/zip) */
export async function makeZip(files) {
  const parts = [], central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const blob = f.data instanceof Blob ? f.data : new Blob([f.data]);
    if (blob.size >= 0xffffffff || offset >= 0xffffffff) throw new Error("This project is too large to be saved as one file (4 GB at most).");
    const name = enc.encode(f.name), crc = await crc32(blob);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true); h.setUint32(18, blob.size, true); h.setUint32(22, blob.size, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, name, blob);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, blob.size, true); c.setUint32(24, blob.size, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(c.buffer, name);
    offset += 30 + name.length + blob.size;
  }
  const size = central.reduce((a, x) => a + x.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e.buffer], { type: "application/zip" });
}

// a ZIP from someone else is read with limits (OWASP A04/A10): a small file cannot unpack to gigabytes
export const ZIP_LIMITS = { entries: 5000, total: 8 * 1024 ** 3, ratio: 200 };
/** Unpacks a deflated entry, stopping once it is far bigger than it should be (a ZIP bomb). */
async function inflate(data, limit) {
  let n = 0;
  const count = new TransformStream({ transform(chunk, ctl) { n += chunk.byteLength; if (n > limit) ctl.error(new Error("This ZIP file unpacks to far more than it holds: it was not opened.")); else ctl.enqueue(chunk); } });
  return new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(count)).blob();
}
/** Blob -> [{name, blob}] (stored or deflated entries). */
export async function readZip(blob) {
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  let eo = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eo = i; break; }
  if (eo < 0) throw new Error("This is not a ZIP file.");
  const n = tail.getUint16(eo + 10, true), csize = tail.getUint32(eo + 12, true), coff = tail.getUint32(eo + 16, true);
  if (n > ZIP_LIMITS.entries) throw new Error(`This ZIP file holds more than ${ZIP_LIMITS.entries} files: it was not opened.`);
  if (coff + csize > blob.size) throw new Error("This ZIP file is damaged.");
  let total = 0;
  const cd = new DataView(await blob.slice(coff, coff + csize).arrayBuffer());
  const out = [];
  let p = 0;
  for (let i = 0; i < n; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true), comp = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), lo = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    p += 46 + nl + xl + cl;
    if (name.endsWith("/")) continue;
    const lh = new DataView(await blob.slice(lo, lo + 30).arrayBuffer());
    const start = lo + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    if (start + comp > blob.size) throw new Error("This ZIP file is damaged.");
    let data = blob.slice(start, start + comp);
    // what it says it unpacks to, and at most 200 times what it takes (plus 1 MB), whatever it says
    total += method === 8 ? size : comp;
    if (total > ZIP_LIMITS.total) throw new Error("This ZIP file is too large to open.");
    if (method === 8) data = await inflate(data, Math.min(size, comp * ZIP_LIMITS.ratio + (1 << 20)));
    else if (method !== 0) throw new Error("This ZIP file uses a compression this editor cannot read.");
    out.push({ name, blob: data });
  }
  return out;
}
