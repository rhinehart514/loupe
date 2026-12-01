// Light / dark per frame: the app's own, or forced. Side by side with one click.
import { h, icon } from '../dom.js';
import { api, on, frameById } from '../state.js';
import { registerFrameMessage, registerInspectorSection } from '../registry.js';
import { section } from '../inspector.js';
import { patch, whenPresent } from '../actions.js';
import { select } from '../selection.js';
import { postTo } from '../frames.js';
import { toast } from '../toast.js';

const send = (f) => postTo(f.id, { type: 'scheme', scheme: f.scheme ?? null });

// Every page load says hello; tell it its scheme. Core handling continues.
registerFrameMessage('hello', (m, f) => { if (f.scheme) send(f); });
on('ops', (ch) => {
  const b = ch.kind('frames');
  if (!b) return;
  for (const [id, fields] of b.updated) if (fields.has('scheme')) { const f = frameById(id); if (f) send(f); }
});

async function pair(f) {
  const scheme = f.scheme === 'dark' ? 'light' : 'dark';
  try {
    const { frames: [v] } = await api('POST', '/api/frames', { near: f.id, path: f.path, target: f.target, group: f.group, width: f.width, height: f.height, steps: f.steps, scheme, name: `${f.name} · ${scheme}` });
    await whenPresent(v.id);
    select(v.id);
  } catch (e) { toast(e.message); }
}

registerInspectorSection({
  id: 'frame.theme', kinds: ['frame'], order: 310,
  // No heading: it's the second row of Render (viewport, then scheme).
  render: (f) => {
    const node = section(null,
      h('div', { class: 'scheme-row' },
        h('div', { class: 'seg seg3', role: 'group', 'aria-label': 'Color scheme' }, [['App', null], ['Light', 'light'], ['Dark', 'dark']].map(([label, s]) =>
          h('button', { 'aria-pressed': String((f.scheme ?? null) === s), onclick: () => patch(f.id, { scheme: s }) }, label))),
        h('button', { class: 'btn', onclick: () => pair(f), title: 'Add a copy of this frame below in the other scheme' }, icon('plus'), f.scheme === 'dark' ? 'Light copy' : 'Dark copy')));
    node.classList.add('joined');
    return node;
  },
});
