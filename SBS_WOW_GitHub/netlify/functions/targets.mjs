// Shared targets and settings for the Therapy WOW dashboard.
//
//   GET    /api/targets  -> the saved targets object, or null
//   PUT    /api/targets  -> body: targets object (JSON)
//   DELETE /api/targets  -> reset to page defaults
//
// If the WRITE_KEY environment variable is set in Netlify, PUT and DELETE need
// a matching x-write-key header.
import { getStore } from '@netlify/blobs';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function authorised(req) {
  const key = process.env.WRITE_KEY;
  return !key || req.headers.get('x-write-key') === key;
}

export default async (req) => {
  const store = getStore({ name: 'sbs-wow2', consistency: 'strong' });
  try {
    if (req.method === 'GET') return json((await store.get('targets', { type: 'json' })) ?? null);
    if (req.method === 'PUT') {
      if (!authorised(req)) return json({ error: 'write key required' }, 401);
      const text = await req.text();
      if (text.length > 200000) return json({ error: 'too large' }, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: 'invalid JSON' }, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'expected an object' }, 400);
      body.savedAt = new Date().toISOString();
      await store.setJSON('targets', body);
      return json(body);
    }
    if (req.method === 'DELETE') {
      if (!authorised(req)) return json({ error: 'write key required' }, 401);
      await store.delete('targets');
      return json({ ok: true });
    }
    return json({ error: 'method not allowed' }, 405);
  } catch (e) {
    console.error('targets function failed', e);
    return json({ error: 'storage error' }, 500);
  }
};

export const config = { path: '/api/targets' };
