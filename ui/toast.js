import { $, h } from './dom.js';

// dot: 'ok' (done), 'err' (failed or broken), or none.
export function toast(text, dot = null) {
  const el = h('div', { class: 'toast' }, dot ? h('span', { class: `dot ${dot}` }) : null, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3200);
}
