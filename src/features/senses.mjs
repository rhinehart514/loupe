// Agent senses and hands on warm headless pages: screenshot, inspect, check, act.
export default {
  name: 'senses',

  server({ route, store, pool, stills, frameUrl, edit }) {
    route('GET', '/api/shot/:id', async ({ params, url }) => {
      const f = store.frame(params.id);
      const png = await pool.screenshot(f.id, frameUrl(f), f, { fullPage: url.searchParams.get('full') === '1' });
      return { __raw: png, type: 'image/png' };
    });

    route('GET', '/api/inspect/:id', async ({ params, url }) => {
      const f = store.frame(params.id);
      const outline = await pool.inspect(f.id, frameUrl(f), f, { selector: url.searchParams.get('selector') || null, maxNodes: Number(url.searchParams.get('max') ?? 220) });
      return { outline };
    });

    route('GET', '/api/check/:id', async ({ params }) => {
      const f = store.frame(params.id);
      return { issues: await pool.check(f.id, frameUrl(f), f) };
    });

    // Drive a frame's state with steps. With `capture`, the state you end in becomes a new
    // frame (path + replayable steps), linked from this one.
    route('POST', '/api/act/:id', async ({ params, body, req }) => {
      const f = store.frame(params.id);
      if (!Array.isArray(body.steps) || !body.steps.length) throw new Error('steps required');
      const r = await pool.act(f.id, frameUrl(f), f, body.steps);
      let frame = null;
      if (body.capture) {
        const c = body.capture === true ? {} : body.capture;
        const last = body.steps[body.steps.length - 1];
        frame = edit(req, 'Capture state', () => {
          const nf = store.addFrame({
            name: c.name ?? `${f.name} · ${last.label ?? last.do}`,
            group: c.group ?? f.group,
            path: r.path,
            target: f.target,
            width: f.width,
            height: f.height,
            after: c.near ? undefined : f.id,
            near: c.near,
            via: c.via ?? last.label ?? (last.selector ? `${last.do} ${last.selector}` : last.do),
            action: body.steps,
            note: c.note,
          });
          if (r.steps.length) nf.steps = r.steps;
          return nf;
        });
        stills.seed(frame, r.png);
      }
      return { path: r.path, navigated: r.navigated, steps: r.steps, log: r.log, errors: r.errors, frame, png: r.png.toString('base64') };
    });
  },

  mcp({ tool, call, text, z, schemas }) {
    tool('loupe_inspect', {
      title: 'Inspect a frame',
      description: 'Text outline of a frame as rendered: element tree with names, positions, sizes, font size/weight, colors, backgrounds, borders, radii, padding, flex/grid and gaps, headed by a token fingerprint (fonts, sizes, colors, radii, gaps in use). Fast (warm page). Pass a selector to zoom into one region.',
      inputSchema: { id: z.string(), selector: z.string().optional(), maxNodes: z.number().int().optional() },
    }, async ({ id, selector, maxNodes }) => {
      const q = new URLSearchParams({ ...(selector ? { selector } : {}), ...(maxNodes ? { max: String(maxNodes) } : {}) });
      return text((await call('GET', `/api/inspect/${id}?${q}`)).outline);
    });

    tool('loupe_check', {
      title: 'Check a frame for defects',
      description: 'Measurable defects in any style: low contrast (with ratio), clipped text, horizontal overflow, targets under 24px, buttons/links without names, unlabeled fields, images without alt, console errors. Each has a selector. Empty list means clean.',
      inputSchema: { id: z.string() },
    }, async ({ id }) => {
      const { issues } = await call('GET', `/api/check/${id}`);
      return text(issues.length ? issues : 'No measurable defects.');
    });

    tool('loupe_act', {
      title: 'Act in a frame',
      description: 'Run steps (click, type, press, hover, scroll, wait, goto) against the frame\'s live state in a headless page and get a screenshot of where you end up. With capture, that state becomes a new frame on the canvas (its path plus replayable steps), linked from this frame by an edge that replays the steps, so flows can be played back.',
      inputSchema: {
        id: z.string(),
        steps: z.array(schemas.step).min(1),
        capture: z.union([z.boolean(), z.object({
          name: z.string().optional().describe('e.g. "Filters — open"'),
          group: z.string().optional(),
          via: z.string().optional().describe('Edge label; defaults to the last step label'),
          near: z.string().optional().describe('Put it in a lane under this frame instead of to the right'),
          note: z.string().optional(),
        })]).optional(),
      },
    }, async ({ id, steps, capture }) => {
      const r = await call('POST', `/api/act/${id}`, { steps, capture });
      return {
        content: [
          { type: 'text', text: JSON.stringify({ path: r.path, navigated: r.navigated, log: r.log, errors: r.errors, captured: r.frame ? { id: r.frame.id, name: r.frame.name, path: r.frame.path, steps: r.frame.steps ?? [] } : null }, null, 2) },
          { type: 'image', data: r.png, mimeType: 'image/png' },
        ],
      };
    });

    tool('loupe_screenshot', {
      title: 'Screenshot a frame',
      description: 'Render a frame exactly as it appears (real app, its viewport, 2x). Use it to look at your work before handing back.',
      inputSchema: { id: z.string(), fullPage: z.boolean().optional() },
    }, async ({ id, fullPage }) => {
      const png = await call('GET', `/api/shot/${id}${fullPage ? '?full=1' : ''}`);
      return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }] };
    });
  },
};
