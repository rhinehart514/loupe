#!/usr/bin/env node
// loupe --target http://localhost:3000 [--root .] [--port 4400] [--name "Buffalo Projects"]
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
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`loupe — a design canvas whose frames are your running product

  --target, -t   your dev server, e.g. http://localhost:3000 (remembered in .loupe/board.json)
  --root, -r     the app's repo; agents work here (default: cwd)
  --board, -b    board folder (default: <root>/.loupe)
  --port, -p     canvas port (default 4400); targets get 4401, 4402, ...
  --name, -n     project name shown on the canvas`);
  process.exit(0);
}

const root = path.resolve(values.root);
const board = values.board ? path.resolve(values.board) : path.join(root, '.loupe');
const loupe = await startLoupe({ root, board, target: values.target, port: Number(values.port), name: values.name });
const targets = [...loupe.runtime].map(([k, t]) => `  ${k.padEnd(8)} ${t.url}  →  ${t.proxyUrl}`).join('\n');
console.log(`\n  Loupe  ${loupe.url}\n  Repo   ${root}\n  Board  ${path.join(board, 'board.json')}\n${targets}\n`);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await loupe.close(); process.exit(0); });
