#!/usr/bin/env node
// Stands in for the Claude Code CLI in tests. As a variation agent it changes the accent in
// tokens.css (one color per variation) in its working directory, then reports like the CLI.
import fs from 'node:fs';
const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';
const n = Number(prompt.match(/You are variation (\d+) of/)?.[1] ?? 0);
if (n) {
  const color = ['#e11d48', '#2563eb', '#16a34a', '#ca8a04'][n - 1];
  fs.writeFileSync('tokens.css', fs.readFileSync('tokens.css', 'utf8').replace(/--accent: [^;]+;/, `--accent: ${color};`));
}
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: n ? `Variation ${n}: accent changed` : 'ok' }] } }));
console.log(JSON.stringify({ type: 'result', result: 'done', is_error: false, total_cost_usd: 0 }));
