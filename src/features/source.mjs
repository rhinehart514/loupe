// Element -> source: which file and line render an element, and small exact edits there.
// The canvas Edit tool (E) and agents (loupe_source, loupe_edit_source) use the same routes.
import { SourceIndex } from '../source.mjs';

export default {
  name: 'source',

  server({ route, store, pool, frameUrl, root }) {
    const index = new SourceIndex(root);

    // The canvas already has the element's info from the injected script.
    route('POST', '/api/source/locate', ({ body }) => ({ root: index.root, ...index.locate(body.element) }));

    // Agents name an element by selector; a warm headless page reads it.
    route('GET', '/api/source/:id', async ({ params, url }) => {
      const f = store.frame(params.id);
      const selector = url.searchParams.get('selector');
      if (!selector) throw new Error('selector is required');
      const { page } = await pool.page(f.id, frameUrl(f), f);
      const element = await page.evaluate((sel) => window.__loupeSource?.(sel) ?? null, selector);
      if (!element) throw new Error(`No element matches ${selector} in ${f.name}`);
      return { root: index.root, element, ...index.locate(element) };
    });

    // The repo's file watch (server.mjs) refreshes warm pages and stills after the write.
    // A person's edit is a step in their undo history, like a canvas edit; an agent's isn't.
    route('POST', '/api/source/edit', ({ body, req }) => {
      const r = index.edit(body);
      if (!r.unchanged && req.headers['x-loupe-actor'] === 'human') {
        const fwd = { file: r.file, line: r.line, from: r.from, to: r.to };
        store.recordEffect(`Edit ${r.file.split('/').pop()}:${r.line}`, { undo: () => index.edit(r.undo), redo: () => index.edit(fwd) });
      }
      return r;
    });
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_source', {
      title: 'Find the source of an element',
      description: 'Which file and line render an element in a frame. Reads the element in the running app (own text, classes, attributes, React component chain and JSX call site in dev builds) and ranks matching lines in the repo. Returns up to 5 candidates with a score; `confident` means the top one clearly wins. `owner` is the nearest React component defined in the repo ({ name, file, line }). When the element is a bare container with nothing of its own to match (candidates empty), `nearby` lists located elements inside it ({ selector, tag, text, file, line, snippet }); call again with one of those selectors. `tokens` are the CSS custom properties its styles use ({ prop, name, value, selector, declared, source: { file, line, selector, value } | null }); change one with loupe_set_token.',
      inputSchema: { id: z.string().describe('Frame id'), selector: z.string().describe('CSS selector, e.g. from loupe_inspect or a comment') },
    }, async ({ id, selector }) => text(await call('GET', `/api/source/${id}?${new URLSearchParams({ selector })}`)));

    tool('loupe_edit_source', {
      title: 'Edit text or classes at a source line',
      description: 'Replace an exact string at or near file:line (from loupe_source), the same edit the canvas Edit tool makes. Refuses when the string is missing or appears more than once nearby. Returns an `undo` edit.',
      inputSchema: { file: z.string(), line: z.number().int(), from: z.string(), to: z.string() },
    }, async (args) => text(await call('POST', '/api/source/edit', args)));
  },
};
