#!/usr/bin/env node
// loupe [--root .] [--target http://localhost:3000] [--port 4400] [--name "Buffalo Projects"]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startLoupe } from '../src/server.mjs';
import { freePort } from '../src/devserver.mjs';

const { values } = parseArgs({
  options: {
    target: { type: 'string', short: 't' },
    root: { type: 'string', short: 'r', default: process.cwd() },
    board: { type: 'string', short: 'b' },
    port: { type: 'string', short: 'p', default: process.env.LOUPE_PORT ?? '4400' },
    name: { type: 'string', short: 'n' },
    dev: { type: 'string', short: 'd' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`loupe — a design canvas whose frames are your running product

  --target, -t   your running dev server, e.g. http://localhost:3000 (remembered in
                 .loupe/board.json). Without it, Loupe starts the app itself (its package.json
                 dev script, by lockfile, on a free port) and stops it when Loupe stops.
  --root, -r     the app's repo; agents work here (default: cwd)
  --board, -b    board folder (default: <root>/.loupe)
  --port, -p     canvas port (default $LOUPE_PORT or 4400; 0 picks a free one).
                 Targets get the next free ports after it.
  --name, -n     project name shown on the canvas (default: package.json name, else folder)
  --dev, -d      how to start the app (and each variation's worktree), with {port}
                 (default: the package manager's dev script with --port {port}; PORT is set too)

  env: LOUPE_PORT, LOUPE_PROXY_HOST (default 127.0.0.1), LOUPE_POOL (warm pages, default 6),
       LOUPE_CHROMIUM (browser path), LOUPE_CLAUDE (claude CLI for agent jobs),
       LOUPE_PROJECTS (the product menu's projects.json)`);
  process.exit(0);
}

const pkgName = (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name || undefined; } catch { return undefined; } };
const port = Number(values.port) || (await freePort());
let loupe;
let current;

async function open(opts) {
  const board = opts.board ?? path.join(opts.root, '.loupe');
  loupe = await startLoupe({ ...opts, board, port, name: opts.name ?? pkgName(opts.root), onSwitch: switchTo });
  current = opts;
  const own = loupe.owned();
  const targets = [...loupe.runtime].map(([k, t]) => `  ${k.padEnd(8)} ${t.url}  →  ${t.proxyUrl}`).join('\n');
  console.log(`\n  Loupe  ${loupe.url}\n  Repo   ${opts.root}\n  Board  ${path.join(board, 'board.json')}\n${own ? `  App    ${own.state.cmd.replaceAll('{port}', new URL(own.state.url).port)}\n` : ''}${targets}\n`);
}

// The product menu: stop this product (and the dev server Loupe started), open the other
// repo on the same port. If it can't open, come back to this one and say why.
let switching = false;
async function switchTo(product) {
  if (switching) return;
  switching = true;
  const prev = current;
  await loupe.close();
  try {
    await open({ root: product.root, name: product.name });
  } catch (e) {
    console.error(`\n  Couldn't open ${product.name}: ${e.message}\n  Back to ${prev.root}\n`);
    await open(prev);
  } finally {
    switching = false;
  }
}

const root = path.resolve(values.root);
await open({ root, board: values.board ? path.resolve(values.board) : undefined, target: values.target, name: values.name, dev: values.dev });

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await loupe.close(); process.exit(0); });
