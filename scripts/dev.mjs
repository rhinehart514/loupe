#!/usr/bin/env node
// The demo app plus Loupe pointed at it, on free ports (or DEMO_PORT / LOUPE_PORT).
// Board: demo/.loupe unless --board. Ctrl-C stops both.
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { freePort } from '../test/harness.mjs';

const { values } = parseArgs({ options: { board: { type: 'string' } } });
const demoPort = Number(process.env.DEMO_PORT) || (await freePort());
const loupePort = Number(process.env.LOUPE_PORT) || (await freePort());
const run = (args) => spawn(process.execPath, args, { stdio: 'inherit' });
const demo = run(['demo/server.mjs', '--port', String(demoPort)]);
const loupe = run(['--watch-path=src', 'bin/loupe.mjs', '--target', `http://localhost:${demoPort}`, '--root', 'demo', '--port', String(loupePort), ...(values.board ? ['--board', values.board] : [])]);
const stop = () => { demo.kill('SIGTERM'); loupe.kill('SIGTERM'); };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(0); });
for (const p of [demo, loupe]) p.on('exit', (code) => { if (code) { stop(); process.exit(code); } });
