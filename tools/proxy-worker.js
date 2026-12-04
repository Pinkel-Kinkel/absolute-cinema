// Absolute Cinema proxy for the iPhone web app (a Cloudflare Worker, free plan).
// iPhone's Safari blocks requests to sites that don't allow them (CORS); the Android app and the
// computer don't need this. It only forwards GET/POST to http(s) URLs and adds CORS headers.
//
// Deploy: dash.cloudflare.com → Workers & Pages → Create → Worker → paste this file → Deploy.
// Then build the web app with:  VITE_PROXY=https://<your-worker>.workers.dev npm run build
export default {
  async fetch(req) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': 'x-content-range, content-type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const target = new URL(req.url).searchParams.get('url');
    let u;
    try { u = new URL(target); } catch { return new Response('bad url', { status: 400, headers: cors }); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return new Response('bad url', { status: 400, headers: cors });
    const headers = { 'User-Agent': 'AbsoluteCinema/1.0' };
    for (const [k, v] of req.headers) if (k.startsWith('x-fwd-')) headers[k.slice(6)] = v;
    const r = await fetch(u.toString(), { method: req.method, headers, body: req.method === 'POST' ? await req.text() : undefined, redirect: 'follow' });
    const out = new Headers(cors);
    out.set('content-type', r.headers.get('content-type') || 'application/octet-stream');
    if (r.headers.get('content-range')) out.set('x-content-range', r.headers.get('content-range'));
    return new Response(r.body, { status: r.status, headers: out });
  },
};
