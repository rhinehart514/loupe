// One box for asking agents, wherever you are: on a frame (the inspector) or on an element
// (the panel next to it). The count decides how: 1 changes your checkout; 2–4 run side by
// side, each in its own git worktree and dev server (variations). On an element, Comment
// leaves the note without running anything, and an agent's answer lands in that note's thread.
import { h, icon } from '../dom.js';
import { api } from '../state.js';
import { registerInspectorSection } from '../registry.js';
import { section } from '../inspector.js';
import { runJob } from '../actions.js';
import { toast } from '../toast.js';

const drafts = new Map(); // where -> { text, count }: survives re-renders

const about = (el, selector) => `About the <${el.tag}>${el.text ? ` "${el.text.slice(0, 80)}"` : ''} (selector ${selector}).`;

// target: { frame, element?, selector?, path?, point? }. Returns the box. text: what the box
// starts with when there's no draft (a broken frame's "Fix this error").
export function askBox(target, { onDone, text = '' } = {}) {
  // A box that starts filled keeps its own draft, so its text never lands in the plain box.
  const key = `${target.selector ? `${target.frame.id} ${target.selector}` : target.frame.id}${text ? ' filled' : ''}`;
  const d = drafts.get(key) ?? { text, count: 1, filled: text };
  // Untouched, it follows what it's filled with (the error changed).
  if (d.text === d.filled) d.text = text;
  d.filled = text;
  drafts.set(key, d);
  let busy = false;
  const onElement = !!target.element;

  const ta = h('textarea', { class: 'input', rows: 2, spellcheck: 'true', placeholder: onElement ? 'Comment, or ask an agent to change this' : 'Ask an agent about this screen' }, d.text);
  ta.addEventListener('input', () => { d.text = ta.value; });

  // The pin sits on the element's top-right corner (it grows up and right from there), so it
  // doesn't cover the text you clicked; clamped inside the frame.
  const pinAt = () => {
    const r = target.element.rect;
    const { width, height } = target.frame;
    const clamp = (v, lo, hi) => Math.round(Math.min(Math.max(v, lo), hi));
    if (!r) return { dx: clamp(target.point?.x ?? 24, 0, width - 26), dy: clamp(target.point?.y ?? 24, 26, height) };
    return { dx: clamp(r.x + r.width, 0, width - 26), dy: clamp(r.y, 26, height) };
  };

  const comment = async (text) => api('POST', '/api/comments', {
    // The board keeps what a note is about, not everything the panel read about the element.
    frameId: target.frame.id, path: target.path, selector: target.selector,
    element: { tag: target.element.tag, text: (target.element.text ?? '').slice(0, 140), role: target.element.role ?? null, classes: (target.element.classes ?? '').slice(0, 160), rect: target.element.rect },
    ...pinAt(), text,
  });

  async function run(kind) {
    const text = ta.value.trim();
    if (!text || busy) return;
    busy = true;
    try {
      if (kind === 'comment') {
        await comment(text);
        toast('Comment added');
      } else if (d.count > 1) {
        const prompt = onElement ? `${text}\n\n${about(target.element, target.selector)}` : text;
        const v = await api('POST', '/api/variations', { frameId: target.frame.id, prompt, count: d.count, mode: 'creative' });
        toast(`Starting ${v.items.length} variations, each in its own worktree`);
      } else if (onElement) {
        // The note is the thread: the agent replies there when it's done.
        const c = await comment(text);
        if (!(await runJob({ kind: 'fix', frameId: target.frame.id, commentId: c.id }))) return;
      } else if (!(await runJob({ kind: 'ask', frameId: target.frame.id, text }))) return;
      d.text = '';
      ta.value = '';
      onDone?.();
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
    }
  }

  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run('ask'); }
    if (e.key === 'Escape') ta.blur();
  });

  const seg = h('div', { class: 'seg seg4 takes', role: 'group', 'aria-label': 'How many takes', title: '2 or more run side by side, each in its own git worktree' },
    [1, 2, 3, 4].map((n) => {
      const b = h('button', { 'aria-pressed': String(d.count === n), onclick: () => {
        d.count = n;
        for (const x of seg.children) x.setAttribute('aria-pressed', String(x === b));
        go.lastChild.textContent = n > 1 ? `Ask for ${n}` : 'Ask agent';
      } }, String(n));
      return b;
    }));
  const go = h('button', { class: 'btn primary', onclick: () => run('ask'), title: '⌘↩' }, icon('spark'), h('span', {}, d.count > 1 ? `Ask for ${d.count}` : 'Ask agent'));
  return h('div', { class: 'ask' }, ta,
    h('div', { class: 'row2' },
      seg,
      h('div', { class: 'btns' }, onElement ? h('button', { class: 'btn', onclick: () => run('comment') }, 'Comment') : null, go)),
    h('p', { class: 'hint' }, onElement ? 'Point at anything in the frame to change it. Takes 2–4 run side by side in worktrees.' : 'Click an element in the frame to ask about just that. Takes 2–4 run side by side in worktrees.'));
}

registerInspectorSection({
  id: 'frame.ask', kinds: ['frame'], order: 200,
  render: (f) => section('Ask an agent', askBox({ frame: f })),
});
