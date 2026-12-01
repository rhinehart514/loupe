#!/usr/bin/env node
// loupe --target http://localhost:3000 [--root .] [--port 4400] [--name "Buffalo Projects"]
import net from 'node:net';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startLoupe } from '../src/server.mjs';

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

  --target, -t   your dev server, e.g. http://localhost:3000 (remembered in .loupe/board.json)
  --root, -r     the app's repo; agents work here (default: cwd)
  --board, -b    board folder (default: <root>/.loupe)
  --port, -p     canvas port (default $LOUPE_PORT or 4400; 0 picks a free one).
                 Targets get the next free ports after it.
  --name, -n     project name shown on the canvas
  --dev, -d      how to start the app in a variation's worktree, with {port}
                 (default: the package manager's dev script with --port {port})

  env: LOUPE_PORT, LOUPE_PROXY_HOST (default 127.0.0.1), LOUPE_POOL (warm pages, default 6),
       LOUPE_CHROMIUM (browser path), LOUPE_CLAUDE (claude CLI for agent jobs)`);
  process.exit(0);
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const root = path.resolve(values.root);
const board = values.board ? path.resolve(values.board) : path.join(root, '.loupe');
const port = Number(values.port) || (await freePort());
const loupe = await startLoupe({ root, board, target: values.target, port, name: values.name, dev: values.dev });
const targets = [...loupe.runtime].map(([k, t]) => `  ${k.padEnd(8)} ${t.url}  →  ${t.proxyUrl}`).join('\n');
console.log(`\n  Loupe  ${loupe.url}\n  Repo   ${root}\n  Board  ${path.join(board, 'board.json')}\n${targets}\n`);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await loupe.close(); process.exit(0); });
