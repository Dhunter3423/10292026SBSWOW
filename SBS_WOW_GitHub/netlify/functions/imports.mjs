// Shared report uploads for the Therapy WOW dashboard.
//
//   GET    /api/imports           -> index: [{ id, name, uploaded, first, last, weeks, rows, asOf, bytes }]
//   GET    /api/imports?id=<id>   -> the stored dataset (gzipped JSON, sent as-is)
//   POST   /api/imports           -> body: gzipped dataset JSON; header x-meta: JSON summary
//   DELETE /api/imports?id=<id>
//
// The page parses the report in the browser and only ever sends aggregates
// (no client names or record numbers). If the WRITE_KEY environment variable
// is set in Netlify, POST and DELETE need a matching x-write-key header.
import { getStore } from '@netlify/blobs';

const CAP = 24;
const MAX_BYTES = 5.5 * 1024 * 1024; // Netlify's synchronous function body limit is 6MB

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function authorised(req) {
  const key = process.env.WRITE_KEY;
  return !key || req.headers.get('x-write-key') === key;
}

export default async (req) => {
  const store = getStore({ name: 'sbs-wow2', consistency: 'strong' });
  const url = new URL(req.url);
  const id = url.searchParams.get('id');
  try {
    if (req.method === 'GET') {
      if (!id) return json((await store.get('imports-index', { type: 'json' })) || []);
      if (!/^[a-z0-9-]{6,64}$/.test(id)) return json({ error: 'bad id' }, 400);
      const buf = await store.get('import/' + id, { type: 'arrayBuffer' });
      if (!buf) return json({ error: 'not found' }, 404);
      return new Response(buf, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' } });
    }
    if (req.method === 'POST') {
      if (!authorised(req)) return json({ error: 'write key required' }, 401);
      const buf = await req.arrayBuffer();
      if (!buf.byteLength) return json({ error: 'empty body' }, 400);
      if (buf.byteLength > MAX_BYTES) return json({ error: 'upload too large' }, 413);
      const head = new Uint8Array(buf.slice(0, 2));
      if (head[0] !== 0x1f || head[1] !== 0x8b) return json({ error: 'expected gzip body' }, 400);
      let meta = {};
      try { meta = JSON.parse(decodeURIComponent(req.headers.get('x-meta') || '{}')); } catch { meta = {}; }
      const newId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      const entry = {
        id: newId,
        name: String(meta.name || 'report').slice(0, 200),
        uploaded: new Date().toISOString(),
        first: String(meta.first || ''), last: String(meta.last || ''),
        weeks: Number(meta.weeks) || 0, rows: Number(meta.rows) || 0,
        asOf: String(meta.asOf || ''), bytes: buf.byteLength
      };
      await store.set('import/' + newId, buf);
      const index = (await store.get('imports-index', { type: 'json' })) || [];
      index.unshift(entry);
      const removed = index.splice(CAP);
      for (const r of removed) await store.delete('import/' + r.id);
      await store.setJSON('imports-index', index);
      return json(entry, 201);
    }
    if (req.method === 'DELETE') {
      if (!authorised(req)) return json({ error: 'write key required' }, 401);
      if (!id || !/^[a-z0-9-]{6,64}$/.test(id)) return json({ error: 'id required' }, 400);
      const index = (await store.get('imports-index', { type: 'json' })) || [];
      await store.delete('import/' + id);
      await store.setJSON('imports-index', index.filter((e) => e.id !== id));
      return json({ ok: true });
    }
    return json({ error: 'method not allowed' }, 405);
  } catch (e) {
    console.error('imports function failed', e);
    return json({ error: 'storage error' }, 500);
  }
};

export const config = { path: '/api/imports' };
