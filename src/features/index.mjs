// Feature registry. A feature is one module; add it here with one line.
// Each may export: name, kinds (board collections), server(ctx), mcp(ctx). See ARCHITECTURE.md.
import board from './board.mjs';
import refs from './refs.mjs';
import senses from './senses.mjs';
import stills from './stills.mjs';
import jobs from './jobs.mjs';
import undo from './undo.mjs';
import source from './source.mjs';
import tokens from './tokens.mjs';
import variations from './variations.mjs';
import draw from './draw.mjs';
import changes from './changes.mjs';
import devserver from './devserver.mjs';
import signals from './signals.mjs';

export default [
  board,
  refs,
  senses,
  stills,
  jobs,
  undo,
  source,
  tokens,
  variations,
  draw,
  changes,
  devserver,
  signals,
];
