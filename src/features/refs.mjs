// Reference images (Mobbin screens, 21st.dev previews, anything) placed next to the flow
// they inform. Always copied into <board>/refs so the board never depends on someone's CDN.
import fs from 'node:fs';
import path from 'node:path';
import { id } from '../store.mjs';

const EXT_FOR = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' };

export default {
  name: 'refs',

  server({ route, store, edit }) {
    route('POST', '/api/refs', async ({ body, req }) => {
      const items = Array.isArray(body.refs) ? body.refs : [body];
      // Download everything first; one dead image (expired CDN link) shouldn't sink the batch.
      const saved = await Promise.allSettled(items.map((r) => saveRef(store.refsDir, r)));
      return edit(req, 'Add references', () => {
        const created = [];
        const failed = [];
        saved.forEach((res, i) => {
          if (res.status === 'fulfilled') created.push(store.addRef({ ...items[i], file: res.value }));
          else failed.push({ index: i, url: items[i].url ?? items[i].path ?? null, error: res.reason?.message ?? String(res.reason) });
        });
        return { refs: created, ...(failed.length ? { failed } : {}) };
      });
    });
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_add_refs', {
      title: 'Add references',
      description: 'Put reference images on the canvas, e.g. Mobbin screens (from the mobbin MCP: search_flows / search_screens) or 21st.dev component previews. Images are copied into .loupe/refs. Use `near` with a frame id to lay a reference row under the flow it informs, in step order.',
      inputSchema: {
        refs: z.array(z.object({
          url: z.string().optional().describe('Image URL'),
          path: z.string().optional().describe('Local image file'),
          caption: z.string().optional().describe('e.g. "Linear — create issue, step 2"'),
          source: z.string().optional().describe('e.g. "Mobbin", "21st.dev"'),
          sourceUrl: z.string().optional(),
          near: z.string().optional().describe('Frame id to sit under (use the first frame of a flow for flow references)'),
          row: z.string().optional().describe('Lane under `near`, e.g. the app name. Each row is one line of references in step order'),
          step: z.number().int().optional().describe('Position in the reference flow'),
          component: z.object({ id: z.number(), name: z.string().optional(), install: z.string().optional() }).optional().describe('21st.dev component metadata, so the canvas can offer "Use this"'),
          group: z.string().optional(),
          width: z.number().int().optional().describe('Display width on the canvas; height follows the image'),
        })).min(1),
      },
    }, async ({ refs }) => text(await call('POST', '/api/refs', { refs })));

    tool('loupe_view_image', {
      title: 'Look at an image',
      description: 'Fetch an image by URL (e.g. a 21st.dev previewUrl) and return it so you can judge it visually before choosing. Up to 6 per call.',
      inputSchema: { urls: z.array(z.string()).min(1).max(6) },
    }, async ({ urls }) => {
      const content = [];
      for (const url of urls) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const type = (res.headers.get('content-type') ?? 'image/png').split(';')[0];
          if (!type.startsWith('image/')) throw new Error(`not an image (${type})`);
          content.push({ type: 'text', text: url }, { type: 'image', data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: type });
        } catch (e) {
          content.push({ type: 'text', text: `${url}: ${e.message}` });
        }
      }
      return { content };
    });
  },
};

// A ref arrives as a URL (Mobbin, 21st, anything), a local file path, or a data URL.
async function saveRef(dir, r) {
  const base = id('ref');
  if (r.dataUrl) {
    const m = r.dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) throw new Error('Bad data URL');
    const file = base + (EXT_FOR[m[1]] ?? '.png');
    fs.writeFileSync(path.join(dir, file), Buffer.from(m[2], 'base64'));
    return file;
  }
  if (r.path) {
    const file = base + (path.extname(r.path) || '.png');
    fs.copyFileSync(path.resolve(r.path), path.join(dir, file));
    return file;
  }
  if (r.url) {
    const resp = await fetch(r.url, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error(`Could not fetch ${r.url}: ${resp.status}`);
    const type = (resp.headers.get('content-type') ?? '').split(';')[0];
    const ext = EXT_FOR[type] ?? (path.extname(new URL(r.url).pathname) || '.png');
    const file = base + ext;
    fs.writeFileSync(path.join(dir, file), Buffer.from(await resp.arrayBuffer()));
    return file;
  }
  throw new Error('A ref needs url, path or dataUrl');
}
