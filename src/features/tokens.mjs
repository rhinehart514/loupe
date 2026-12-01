// Design tokens: the app's CSS custom properties as it renders them, paired with where each is
// declared in the repo. Editing a token rewrites that declaration; frames hot-reload.
import { SourceIndex } from '../source.mjs';

export default {
  name: 'tokens',

  server({ route, store, pool, frameUrl, root }) {
    const index = new SourceIndex(root);

    route('GET', '/api/tokens/:id', async ({ params }) => {
      const f = store.frame(params.id);
      const { page } = await pool.page(f.id, frameUrl(f), f);
      const live = await page.evaluate(() => window.__loupeTokens?.() ?? []);
      const defs = index.tokenDefs();
      const byName = new Map(live.map((t) => [t.name, t]));
      const sourceOf = (t) => {
        const d = t && defs.has(t.name) ? index.tokenDef(t.name, t.selector, t.declared) : null;
        return d ? { file: d.file, line: d.line, value: d.value, selector: d.selector } : null;
      };
      return {
        root: index.root,
        tokens: live.map((t) => {
          const source = sourceOf(t);
          // An alias (--color-sage: var(--sage)) is edited where the value lives.
          let alias = null;
          let at = source;
          for (let hop = 0; hop < 4 && at; hop += 1) {
            const m = at.value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
            if (!m) break;
            const next = byName.get(m[1]);
            const ns = sourceOf(next);
            if (!ns) break;
            alias = { name: m[1], selector: next.selector, declared: next.declared, source: ns };
            at = ns;
          }
          return { ...t, source, alias };
        }),
      };
    });

    // { name, value, selector? }: rewrite the declaration the running app uses.
    // A person's change is a step in their undo history; an agent's isn't.
    route('POST', '/api/tokens', ({ body, req }) => {
      if (!/^--[\w-]+$/.test(body.name ?? '')) throw new Error('name must be a custom property, e.g. --color-accent');
      if (typeof body.value !== 'string' || !body.value.trim() || /[;{}]/.test(body.value)) throw new Error('value must be a CSS value without ; { }');
      const r = index.setToken(body.name, body.value.trim(), body.selector, body.declared);
      if (r.from !== r.to && req.headers['x-loupe-actor'] === 'human') {
        const sel = r.undo.selector;
        store.recordEffect(`Change ${r.name}`, {
          undo: () => index.setToken(r.name, r.from, sel, r.to),
          redo: () => index.setToken(r.name, r.to, sel, r.from),
        });
      }
      return r;
    });
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_tokens', {
      title: 'Read design tokens',
      description: 'The app\'s CSS custom properties as a frame renders them (name, resolved value, kind: color/size/number/other) and where each is declared in the repo (file:line, selector). Use them instead of hard-coded values.',
      inputSchema: { id: z.string().describe('Frame id') },
    }, async ({ id }) => text(await call('GET', `/api/tokens/${id}`)));

    tool('loupe_set_token', {
      title: 'Change a design token',
      description: 'Rewrite a custom property\'s declaration in the repo\'s CSS (the same edit as the Tokens tab). Pass selector from loupe_tokens to pick the light or dark block. Returns `undo`: call again with it to revert.',
      inputSchema: { name: z.string(), value: z.string(), selector: z.string().optional(), declared: z.string().optional().describe('The current declared value from loupe_tokens; picks the right file when several declare it') },
    }, async (args) => text(await call('POST', '/api/tokens', args)));
  },
};
