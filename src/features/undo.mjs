// Undo and redo for what people do on the canvas. Server-side, as inverse ops, so undoing
// streams to every open canvas like any other edit. Agent edits are not in the history.
export default {
  name: 'undo',
  server({ route, store }) {
    route('POST', '/api/undo', () => store.undo());
    route('POST', '/api/redo', () => store.redo());
    route('GET', '/api/history', () => store.history());
  },
};
