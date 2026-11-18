// A tiny SPA to exercise Loupe: client-side routes, buttons, a form.
import http from 'node:http';
const page = `<!doctype html><html><head><meta charset="utf-8"><title>Demo</title>
<style>body{font:15px/1.5 -apple-system,Inter,sans-serif;margin:0;color:#141414;background:#fafaf9}
nav{display:flex;gap:16px;padding:16px 32px;border-bottom:1px solid #e7e5e4}a{color:inherit}
main{padding:48px 32px;max-width:720px}h1{font-size:32px;letter-spacing:-.02em;margin:0 0 8px}
button{font:inherit;padding:8px 14px;border-radius:8px;border:0;background:#141414;color:#fff}
.card{border:1px solid #e7e5e4;border-radius:12px;padding:16px;margin:12px 0;background:#fff}</style></head>
<body><nav><a href="/" data-link>Home</a><a href="/projects" data-link>Projects</a><a href="/profile" data-link>Profile</a></nav><main id="m"></main>
<script>
const views={
 '/':()=>'<h1>Buffalo, building</h1><p>What people here are making this week.</p><button data-go="/projects">See projects</button>',
 '/projects':()=>'<h1>Projects</h1><div class="card">RodentRadar</div><div class="card">Strelva</div><button data-go="/projects/new">Add project</button>',
 '/projects/new':()=>'<h1>New project</h1><input placeholder="Name"> <button data-go="/projects?created=1">Create</button>',
 '/profile':()=>'<h1>Profile</h1><p>Nothing here yet.</p>'};
function render(){const v=views[location.pathname]||(()=>'<h1>Not found</h1>');document.getElementById('m').innerHTML=v();}
function go(p){history.pushState({},'',p);render();}
document.addEventListener('click',e=>{const a=e.target.closest('[data-link]');if(a){e.preventDefault();go(a.getAttribute('href'));}
 const b=e.target.closest('[data-go]');if(b)go(b.dataset.go);});
addEventListener('popstate',render);render();
</script></body></html>`;
http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' }); res.end(page); }).listen(5199, () => console.log('demo on http://localhost:5199'));
