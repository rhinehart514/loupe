// The app's dev server when Loupe started it (restart it from the canvas), and the product
// menu: switch Loupe to another of your repos, listed in the SEO tool's projects.json.
// LOUPE_PROJECTS points at a different projects file (tests use it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { devCommand } from '../devserver.mjs';

const projectsFile = () => process.env.LOUPE_PROJECTS ?? path.join(os.homedir(), 'Desktop', 'strelva', 'strelva-tools', 'seo', 'projects.json');

// Products whose repo exists here. Repo paths are ~/…, absolute, or relative to the workspace
// two folders above the file (how the SEO tool resolves them). A missing file lists nothing.
function products(root) {
  const file = projectsFile();
  if (!fs.existsSync(file)) return [];
  const { projects = [] } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const base = path.resolve(path.dirname(file), '..', '..');
  const here = fs.realpathSync(root);
  const seen = new Set();
  const out = [];
  for (const p of projects) {
    if (p.kind !== 'product' || typeof p.repo !== 'string') continue;
    const dir = p.repo.startsWith('~') ? path.join(os.homedir(), p.repo.slice(1)) : path.resolve(base, p.repo);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    const real = fs.realpathSync(dir);
    if (seen.has(real)) continue;
    seen.add(real);
    out.push({ id: p.id, name: p.name ?? p.id, root: real, current: real === here });
  }
  return out;
}

export default {
  name: 'devserver',

  server({ route, root, owned, onSwitch }) {
    route('POST', '/api/targets/:name/restart', async ({ params }) => {
      const own = owned();
      if (params.name !== 'main' || !own) throw new Error(`Loupe didn't start ${params.name}, so it can't restart it`);
      await own.restart();
      return { name: 'main', ...own.view() };
    });

    route('GET', '/api/products', () => ({ products: products(root) }));

    // Answers first, then bin/loupe.mjs stops this product (and the dev server Loupe owns)
    // and starts Loupe on the other repo, same port. The canvas reloads when it's back.
    route('POST', '/api/products/switch', ({ body }) => {
      const p = products(root).find((x) => x.id === body.id);
      if (!p) throw new Error(`No product ${body.id} with a repo on this machine`);
      if (p.current) return { switching: false, product: p };
      if (!onSwitch) throw new Error('Switching products needs Loupe started from bin/loupe.mjs');
      if (!devCommand(p.root) && !fs.existsSync(path.join(p.root, '.loupe', 'board.json'))) throw new Error(`${p.name} has no dev script in package.json, so Loupe can't start it`);
      setTimeout(() => onSwitch(p), 50);
      return { switching: true, product: p };
    });
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_restart_target', {
      title: 'Restart the app',
      description: 'Restart the dev server Loupe started for the main target (when Loupe was run without --target). Read its status and last log lines with loupe_board (targets.main.owned).',
      inputSchema: { name: z.string().default('main') },
    }, async ({ name }) => text(await call('POST', `/api/targets/${encodeURIComponent(name)}/restart`, {})));

    tool('loupe_switch_product', {
      title: 'Switch product',
      description: 'Without id: list the products whose repo is on this machine. With id: switch the canvas to that product. Stops this product\'s dev server, then Loupe restarts on the other repo (its board, targets and dev server) at the same URL; every open canvas reloads.',
      inputSchema: { id: z.string().optional() },
    }, async ({ id }) => text(id ? await call('POST', '/api/products/switch', { id }) : await call('GET', '/api/products')));
  },
};
