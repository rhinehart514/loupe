// The board itself: frames, edges, comments, items, targets, batches.
export default {
  name: 'board',

  server({ route, store, stills, pool, frameUrl, edit, snapshot, startTarget, checkTargets }) {
    route('GET', '/api/board', () => snapshot());

    route('POST', '/api/frames', ({ body, req }) => edit(req, 'Add frame', () => {
      const list = Array.isArray(body.frames) ? body.frames : [body];
      const created = [];
      for (const f of list) {
        // `after` may refer to a frame created earlier in the same call by its index ("#0").
        const after = typeof f.after === 'string' && f.after.startsWith('#') ? created[Number(f.after.slice(1))]?.id : f.after;
        created.push(store.addFrame({ ...f, after }));
      }
      return { frames: created };
    }));

    route('POST', '/api/edges', ({ body, req }) => edit(req, 'Connect', () => store.link(body.from, body.to, body.label, body.action)));

    route('PATCH', '/api/items/:id', ({ params, body, req }) => edit(req, 'Edit', () => store.update(params.id, body)));

    const forget = (id) => { pool.forget(id); stills.forget(id); };
    route('DELETE', '/api/items/:id', ({ params, req }) => edit(req, 'Delete', () => {
      forget(params.id);
      return { ok: store.remove(params.id) };
    }));

    // Many edits as one step (multi-select move, nudge, delete):
    //   { ops: [{ op: 'update', id, patch } | { op: 'remove', id }], label? }
    route('POST', '/api/batch', ({ body, req }) => edit(req, body.label ?? 'Edit', () => {
      const out = [];
      for (const o of body.ops ?? []) {
        if (o.op === 'update') out.push(store.update(o.id, o.patch));
        else if (o.op === 'remove') { forget(o.id); out.push({ id: o.id, ok: store.remove(o.id) }); }
        else throw new Error(`Unknown op ${o.op}`);
      }
      return { items: out };
    }));

    route('POST', '/api/comments', async ({ body, req }) => {
      // A comment on an element by selector (agents): read the element where it renders, so the
      // pin lands on it and the note carries what it's about, like one you click on the canvas.
      if (body.selector && !body.element) {
        const f = store.frame(body.frameId);
        const { page } = await pool.page(f.id, frameUrl(f), f);
        const el = await page.evaluate((sel) => {
          const e = document.querySelector(sel);
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return { tag: e.tagName.toLowerCase(), text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140), classes: String(e.getAttribute('class') ?? '').slice(0, 160), rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } };
        }, body.selector);
        if (!el) throw new Error(`No element matches ${body.selector} in ${f.name}`);
        body = { ...body, element: el, dx: body.dx ?? el.rect.x + Math.min(el.rect.width, 24), dy: body.dy ?? el.rect.y + Math.min(el.rect.height / 2, 12) };
      }
      return edit(req, 'Comment', () => store.addComment(body));
    });
    route('POST', '/api/comments/:id/reply', ({ params, body, req }) => edit(req, 'Reply', () => store.reply(params.id, body)));

    route('GET', '/api/targets', () => snapshot().targets);
    route('POST', '/api/targets', async ({ body }) => {
      if (!body.name || !body.url) throw new Error('name and url are required');
      store.board.targets[body.name] = body.url;
      const t = await startTarget(body.name, body.url);
      store.commit();
      checkTargets();
      return { name: body.name, url: t.url, proxy: t.proxyUrl };
    });
  },

  mcp({ tool, call, text, z, schemas }) {
    tool('loupe_board', {
      title: 'Read the board',
      description: 'Frames (with path, target, size, flow, and what\'s wrong when a frame is broken), edges, open comments and references currently on the canvas, plus the dev-server targets. loupe_signals has the full error and the file it points at.',
      inputSchema: {},
    }, async () => {
      const { board, targets, project } = await call('GET', '/api/board');
      const { errors } = await call('GET', '/api/signals');
      const open = board.comments.filter((c) => c.status === 'open');
      return text({
        project,
        targets,
        flows: [...new Set(board.frames.map((f) => f.group))].map((g) => ({
          flow: g,
          frames: board.frames.filter((f) => f.group === g).sort((a, b) => a.y - b.y || a.x - b.x)
            .map(({ id, name, path, target, width, height, note }) => ({ id, name, path, target, size: `${width}x${height}`, note, openComments: open.filter((c) => c.frameId === id).length, ...(errors[id] ? { broken: errors[id].message } : {}) })),
        })),
        edges: board.edges.map(({ id, from, to, label }) => ({ id, from, to, label })),
        refs: board.refs.map(({ id, caption, source, group }) => ({ id, caption, source, flow: group })),
        openComments: open.length,
      });
    });

    const frameShape = z.object({
      name: z.string().optional().describe('Human name of the state, e.g. "Profile — empty, first visit"'),
      path: z.string().describe('Route plus query on the target, e.g. "/profile?fixture=empty"'),
      group: z.string().optional().describe('Flow / surface this frame belongs to; frames in a flow share a row'),
      target: z.string().optional().describe('Target name (default "main"); add worktrees with loupe_add_target'),
      viewport: z.enum(['desktop', 'laptop', 'tablet', 'mobile']).optional(),
      scheme: z.enum(['light', 'dark']).optional().describe('Force light or dark mode in this frame (default: the app\'s own). Change later with loupe_update { scheme }'),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      after: z.string().optional().describe('Place right of this frame id and link to it. "#0" refers to the first frame in this same call'),
      via: z.string().optional().describe('Label for the edge from `after`: the action, e.g. "Click Add project"'),
      near: z.string().optional().describe('Place in a lane under this frame id (variants)'),
      note: z.string().optional().describe('When this state happens / what it is for'),
      steps: z.array(z.record(z.string(), z.any())).optional().describe('Replayed after load to reach a state with no URL; same format as loupe_act steps'),
    });

    tool('loupe_add_frames', {
      title: 'Add frames',
      description: 'Add live frames of the running app. Lay out a flow by chaining `after` + `via`. Each frame is a real route/state, so prefer fixture or query-param routes that force a specific state (empty, loading, error, heavy data).',
      inputSchema: { frames: z.array(frameShape).min(1) },
    }, async ({ frames }) => text(await call('POST', '/api/frames', { frames })));

    tool('loupe_update', {
      title: 'Update an item',
      description: 'Patch any frame, edge, comment or reference by id (e.g. {path}, {name}, {group}, {x,y}, {width,height}, {label}, {target}).',
      inputSchema: { id: z.string(), patch: z.record(z.string(), z.any()) },
    }, async ({ id, patch }) => text(await call('PATCH', `/api/items/${id}`, patch)));

    tool('loupe_remove', {
      title: 'Remove items',
      description: 'Remove frames, edges, comments or references by id.',
      inputSchema: { ids: z.array(z.string()).min(1) },
    }, async ({ ids }) => {
      await call('POST', '/api/batch', { ops: ids.map((id) => ({ op: 'remove', id })) });
      return text({ removed: ids });
    });

    tool('loupe_link', {
      title: 'Connect two frames',
      description: 'Draw a flow edge from one frame to another, labelled with the action that moves between them.',
      inputSchema: { from: z.string(), to: z.string(), label: z.string().optional(), action: z.array(schemas.step).optional().describe('Steps that move from `from` to `to`, so the flow can be played') },
    }, async (a) => text(await call('POST', '/api/edges', a)));

    tool('loupe_comments', {
      title: 'Read comments',
      description: 'Notes the human pinned to exact elements in frames. Each has the frame path, a CSS selector, the element tag/text/classes and rect. Fix the code, then reply with what changed and resolve.',
      inputSchema: { status: z.enum(['open', 'resolved', 'all']).optional() },
    }, async ({ status = 'open' }) => {
      const { board } = await call('GET', '/api/board');
      const frames = Object.fromEntries(board.frames.map((f) => [f.id, f]));
      return text(board.comments.filter((c) => status === 'all' || c.status === status).map((c) => ({
        id: c.id,
        status: c.status,
        text: c.text,
        frame: frames[c.frameId] ? { id: c.frameId, name: frames[c.frameId].name, flow: frames[c.frameId].group, target: frames[c.frameId].target } : null,
        path: c.path,
        selector: c.selector,
        element: c.element,
        ...(c.images ? { images: c.images } : {}),
        replies: c.replies,
      })));
    });

    tool('loupe_reply', {
      title: 'Reply to a comment',
      description: 'Reply on a comment thread; set resolve=true once the change is in the code and visible in the frame, or reopen=true if it isn\'t fixed after all.',
      inputSchema: { id: z.string(), text: z.string().optional(), resolve: z.boolean().optional(), reopen: z.boolean().optional() },
    }, async ({ id, text: t, resolve, reopen }) => text(await call('POST', `/api/comments/${id}/reply`, { text: t, resolve, reopen, author: 'agent' })));

    tool('loupe_add_target', {
      title: 'Add a target',
      description: 'Register another running dev server (e.g. a git worktree with a variant) so frames can point at it with target=<name>.',
      inputSchema: { name: z.string(), url: z.string() },
    }, async (a) => text(await call('POST', '/api/targets', a)));

    tool('loupe_add_frame_note', {
      title: 'Leave a note on a frame or element',
      description: 'Pin an agent note to a frame, e.g. findings from a review. With a selector it pins to that element (like a human comment: it carries the element and opens a thread); otherwise at a point (dx, dy). Shows as a dark pin on the canvas.',
      inputSchema: { frameId: z.string(), text: z.string(), selector: z.string().optional(), dx: z.number().optional(), dy: z.number().optional() },
    }, async (a) => text(await call('POST', '/api/comments', { ...a, author: 'agent' })));
  },
};
