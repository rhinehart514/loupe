#!/usr/bin/env node
// Stands in for the Claude Code CLI in tests. As a variation agent it changes the accent in
// tokens.css (one color per variation) in its working directory, then reports like the CLI.
// Asked to "make the accent purple", it does, adds agent-added.txt, and reports a session id
// like the real CLI's init and result events. "FAKE_FAIL" exits 1. "FAKE_SLOW" works for 20s.
import fs from 'node:fs';
const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';
const n = Number(prompt.match(/You are variation (\d+) of/)?.[1] ?? 0);
const edit = /make the accent purple/i.test(prompt);
const session = edit ? { session_id: 'fake-session-1' } : {};
if (edit) console.log(JSON.stringify({ type: 'system', subtype: 'init', ...session }));
if (n) {
  const color = ['#e11d48', '#2563eb', '#16a34a', '#ca8a04'][n - 1];
  fs.writeFileSync('tokens.css', fs.readFileSync('tokens.css', 'utf8').replace(/--accent: [^;]+;/, `--accent: ${color};`));
}
if (edit) {
  fs.writeFileSync('tokens.css', fs.readFileSync('tokens.css', 'utf8').replace(/--accent: [^;]+;/, '--accent: #7c3aed;'));
  fs.writeFileSync('agent-added.txt', 'made by the agent\n');
}
if (prompt.includes('FAKE_SLOW')) {
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__loupe__loupe_screenshot', input: { id: 'frame' } }] } }));
  await new Promise((r) => setTimeout(r, 20000));
}
if (prompt.includes('FAKE_FAIL')) {
  console.log(JSON.stringify({ type: 'result', result: 'It broke', is_error: true, total_cost_usd: 0 }));
  process.exit(1);
}
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: n ? `Variation ${n}: accent changed` : 'ok' }] } }));
console.log(JSON.stringify({ type: 'result', result: edit ? 'Made the accent purple.' : 'done', is_error: false, total_cost_usd: 0, ...session }));
