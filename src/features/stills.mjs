// Canvas stills (level of detail). The canvas says which frames it shows as stills, so code
// changes refresh those first, and asks for the size that fits the frame on screen.
export default {
  name: 'stills',
  server({ route, stills }) {
    route('POST', '/api/interest', ({ body }) => {
      stills.interest = new Set(Array.isArray(body.ids) ? body.ids : []);
      return { ok: true };
    });
    route('GET', '/api/snap/:id', async ({ params, url, res }) => {
      const out = await stills.get(params.id, url.searchParams.get('w'), { wait: url.searchParams.get('async') !== '1' });
      if (!out) { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end(); }
      const { buf, type } = out;
      // The URL carries the version and the frame's state key, so a given URL never changes.
      return { __raw: buf, type, cache: url.searchParams.has('v') ? 'private, max-age=600' : 'no-store' };
    });
  },
};
