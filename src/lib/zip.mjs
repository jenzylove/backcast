// Minimal zip reader using the central directory (handles zips that use data descriptors).
import { inflateRawSync } from 'node:zlib';
export function listZip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.push({ name, method, csize, lho });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
export function readEntry(buf, ent) {
  const n = buf.readUInt16LE(ent.lho + 26), m = buf.readUInt16LE(ent.lho + 28);
  const data = buf.subarray(ent.lho + 30 + n + m, ent.lho + 30 + n + m + ent.csize);
  return ent.method === 0 ? data : inflateRawSync(data);
}
