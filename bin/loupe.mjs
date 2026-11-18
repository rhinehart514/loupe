#!/usr/bin/env node
// loupe --target http://localhost:3000 [--root .] [--port 4400] [--name "Buffalo Projects"]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startLoupe } from '../src/server.mjs';

const { values } = parseArgs({
  options: {
    target: { type: 'string', short: 't' },
    root: { type: 'string', short: 'r', default: process.cwd() },
    port: { type: 'string', short: 'p', default: process.env.LOUPE_PORT ?? '4400' },
    name: { type: 'string', short: 'n' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`loupe — a design canvas whose frames are your running product

  --target, -t   your dev server, e.g. http://localhost:3000 (remembered in .loupe/board.json)
  --root, -r     repo root; the board lives at <root>/.loupe (default: cwd)
  --port, -p     canvas port (default 4400); targets get 4401, 4402, ...
  --name, -n     project name shown on the canvas`);
  process.exit(0);
}

const root = path.resolve(values.root);
const loupe = await startLoupe({ root, target: values.target, port: Number(values.port), name: values.name });
const targets = [...loupe.runtime].map(([k, t]) => `  ${k.padEnd(8)} ${t.url}  →  ${t.proxyUrl}`).join('\n');
console.log(`\n  Loupe  ${loupe.url}\n  Board  ${path.join(root, '.loupe', 'board.json')}\n${targets}\n`);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await loupe.close(); process.exit(0); });
