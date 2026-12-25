#!/usr/bin/env node
// Builds data/baseline.bin (gzipped JSON) from a Service Line Detail Report (.csv, or the .zip it downloads as).
//
//   node tools/condense_sldr.mjs "102070 - Service Line Detail Report.csv"
//   node tools/condense_sldr.mjs CompiledReports_123.zip  [out.json]
//
// Uses the same parser as the dashboard page (tools/sldr-core.cjs), so the
// numbers it bakes in are exactly the numbers an upload would produce.
// No client names, MRNs or addresses are written. Only aggregates and counts.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createAggregator } = require('./sldr-core.cjs');

const src = process.argv[2];
const out = process.argv[3] || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'baseline.bin');
if (!src) { console.error('usage: node tools/condense_sldr.mjs <report.csv|report.zip> [out.json]'); process.exit(1); }

function csvStreamFromZip(file) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const tailLen = Math.min(size, 65557);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a zip file');
  let cdOff = tail.readUInt32LE(eocd + 16), cdCount = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  // zip64
  if (cdOff === 0xffffffff || cdSize === 0xffffffff) {
    const loc = eocd - 20;
    const z64off = Number(tail.readBigUInt64LE(loc + 8));
    const z = Buffer.alloc(56); fs.readSync(fd, z, 0, 56, z64off);
    cdCount = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48));
  }
  const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
  let p = 0, entry = null;
  for (let k = 0; k < cdCount; k++) {
    const method = cd.readUInt16LE(p + 10);
    let csize = cd.readUInt32LE(p + 20);
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    let lho = cd.readUInt32LE(p + 42);
    const name = cd.slice(p + 46, p + 46 + nlen).toString('utf8');
    if (csize === 0xffffffff || lho === 0xffffffff) {
      let x = p + 46 + nlen; const xe = x + xlen;
      while (x < xe) {
        const id = cd.readUInt16LE(x), sz = cd.readUInt16LE(x + 2); let q = x + 4;
        if (id === 1) {
          if (cd.readUInt32LE(p + 24) === 0xffffffff) q += 8;
          if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (lho === 0xffffffff) { lho = Number(cd.readBigUInt64LE(q)); }
        }
        x += 4 + sz;
      }
    }
    if (/\.csv$/i.test(name) && !entry) entry = { name, method, csize, lho };
    p += 46 + nlen + xlen + clen;
  }
  if (!entry) throw new Error('No .csv inside the zip');
  const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, entry.lho);
  const dataStart = entry.lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  fs.closeSync(fd);
  const raw = fs.createReadStream(file, { start: dataStart, end: dataStart + entry.csize - 1 });
  return { name: entry.name, stream: entry.method === 8 ? raw.pipe(zlib.createInflateRaw()) : raw };
}

const t0 = Date.now();
let stream, name = path.basename(src);
if (/\.zip$/i.test(src)) { const z = csvStreamFromZip(src); stream = z.stream; name = z.name; }
else stream = fs.createReadStream(src);
stream.setEncoding('utf8');
// lob.json at the repo root says which line of business this dashboard is for.
const lobFile = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'lob.json');
const lob = fs.existsSync(lobFile) ? JSON.parse(fs.readFileSync(lobFile, 'utf8')).lob : 'therapy';
const agg = createAggregator({ fileName: name, lob });
for await (const chunk of stream) agg.push(chunk);
const ds = agg.end();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, /\.json$/.test(out) ? JSON.stringify(ds) : zlib.gzipSync(JSON.stringify(ds), { level: 9 }));
const gz = fs.statSync(out).size;
console.log(`${name}: ${ds.source.rows} rows, ${ds.source.kept} kept, ${ds.dims.weeks.length} weeks, ` +
  `${ds.f.n.length} aggregate lines, as of ${ds.source.asOf}`);
console.log(`dropped: ${JSON.stringify(ds.dropped)}`);
console.log(`wrote ${out}: ${(fs.statSync(out).size / 1e6).toFixed(1)}MB (${(gz / 1e6).toFixed(2)}MB gzipped) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
