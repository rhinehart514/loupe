// A tiny SPA to exercise Loupe: client-side routes, buttons, a form.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
const { values: args } = parseArgs({ options: { port: { type: 'string', short: 'p' } }, strict: false });
// Design tokens are a real stylesheet, read per request, so editing it changes the page.
const ROOT = process.env.DEMO_ROOT ?? path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(args.port ?? process.env.DEMO_PORT ?? process.env.PORT ?? 5199);
const page = `<!doctype html><html><head><meta charset="utf-8"><title>Demo</title><link rel="stylesheet" href="/tokens.css">
<style>body{font:15px/1.5 -apple-system,Inter,sans-serif;margin:0;color:#141414;background:#fafaf9}
nav{display:flex;gap:16px;padding:16px 32px;border-bottom:1px solid #e7e5e4}a{color:inherit}
main{padding:48px 32px;max-width:720px}h1{font-size:32px;letter-spacing:-.02em;margin:0 0 8px}
button{font:inherit;padding:8px 14px;border-radius:var(--radius);border:0;background:var(--button-bg);color:#fff}
.card{border:1px solid #e7e5e4;border-radius:12px;padding:16px;margin:12px 0;background:#fff}
@media (prefers-color-scheme: dark){body{background:#111110;color:#f5f5f4}}</style></head>
<body><nav><a href="/" data-link>Home</a><a href="/projects" data-link>Projects</a><a href="/profile" data-link>Profile</a></nav><main id="m"></main>
<script>
const views={
 '/':()=>'<h1>Buffalo, building</h1><p>What people here are making this week.</p><button data-go="/projects">See projects</button>',
 '/projects':()=>'<h1>Projects</h1><div class="card">RodentRadar</div><div class="card">Strelva</div><button data-go="/projects/new">Add project</button>',
 '/projects/new':()=>'<h1>New project</h1><input placeholder="Name"> <button data-go="/projects?created=1">Create</button>',
 '/profile':()=>'<h1>Profile</h1><p>Nothing here yet.</p>',
 // A screen that breaks, for broken-frame tests.
 '/broken':()=>{throw new Error('Broken on purpose');},
 // A stand-in for a heavy dev-mode app: lots of DOM and a long boot task. Used by test/perf.mjs.
 '/heavy':()=>{const t=performance.now();while(performance.now()-t<120){}return '<h1>Heavy</h1>'+Array.from({length:1500},(_,i)=>'<div class=card>Item '+i+'<button>Open</button></div>').join('');}};
function render(){const v=views[location.pathname]||(()=>'<h1>Not found</h1>');document.getElementById('m').innerHTML=v();}
function go(p){history.pushState({},'',p);render();}
document.addEventListener('click',e=>{const a=e.target.closest('[data-link]');if(a){e.preventDefault();go(a.getAttribute('href'));}
 const b=e.target.closest('[data-go]');if(b)go(b.dataset.go);});
addEventListener('popstate',render);render();
// Hot reload for the stylesheet, like a real dev server: swap it in when it changes on disk.
let css='';setInterval(async()=>{const t=await(await fetch('/tokens.css',{cache:'no-store'})).text();if(css&&t!==css)document.querySelector('link[href^="/tokens.css"]').href='/tokens.css?'+Date.now();css=t;},500);
</script></body></html>`;
http.createServer((req, res) => {
  if (req.url.startsWith('/tokens.css')) { res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(ROOT, 'tokens.css'))); }
  res.writeHead(req.url.startsWith('/500') ? 500 : 200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' }); res.end(page); }).listen(PORT, function () { console.log(`demo on http://localhost:${this.address().port}`); });
