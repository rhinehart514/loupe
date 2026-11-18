import { $, h } from './dom.js';

export function toast(text, rec = false) {
  const el = h('div', { class: 'toast' }, rec ? h('span', { class: 'dot' }) : null, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3200);
}
