// Drawing on the canvas: rectangles, ellipses, lines, arrows, text, sticky notes and pen paths.
// They're annotations around the product (callouts, sketches, notes to agents), never a second
// picture of it: frames stay the real app. Shapes live in board.shapes, move and undo like
// frames, export as SVG, and a note can be sent to an agent.
import { id as newId } from '../store.mjs';

export const TYPES = ['rect', 'ellipse', 'line', 'arrow', 'text', 'note', 'path'];
const NOTE_COLORS = { yellow: '#fde68a', pink: '#fbcfe8', green: '#bbf7d0', blue: '#bfdbfe', purple: '#ddd6fe', orange: '#fed7aa', gray: '#e5e7eb', white: '#ffffff' };

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const color = (v, d) => (typeof v === 'string' && v.length < 64 && !/[<>"';{}]/.test(v) ? v : d);

// Defaults per type, then whatever was given (validated once, here).
export function shape(input) {
  const type = TYPES.includes(input.type) ? input.type : null;
  if (!type) throw new Error(`type must be one of ${TYPES.join(', ')}`);
  const base = {
    rect: { width: 160, height: 100, fill: '#e7e5e4', stroke: 'none', strokeWidth: 0, radius: 8 },
    ellipse: { width: 120, height: 120, fill: '#e7e5e4', stroke: 'none', strokeWidth: 0 },
    line: { width: 160, height: 0, fill: 'none', stroke: '#141414', strokeWidth: 2 },
    arrow: { width: 160, height: 0, fill: 'none', stroke: '#141414', strokeWidth: 2 },
    text: { width: 240, height: 40, fill: 'none', text: 'Text', fontSize: 24, fontWeight: 500, color: '#141414', align: 'left' },
    note: { width: 220, height: 160, fill: NOTE_COLORS.yellow, text: '', fontSize: 15, fontWeight: 400, color: '#1c1917', align: 'left' },
    path: { width: 100, height: 100, fill: 'none', stroke: '#141414', strokeWidth: 3 },
  }[type];
  const s = { id: newId('sh'), type, ...base, x: num(input.x, 0), y: num(input.y, 0) };
  if (input.width != null) s.width = Math.max(0, num(input.width, s.width));
  if (input.height != null) s.height = Math.max(0, num(input.height, s.height));
  if (input.fill != null) s.fill = color(NOTE_COLORS[input.fill] ?? input.fill, s.fill);
  if (input.stroke != null) s.stroke = color(input.stroke, s.stroke);
  if (input.strokeWidth != null) s.strokeWidth = Math.max(0, num(input.strokeWidth, s.strokeWidth ?? 0));
  if (input.radius != null) s.radius = Math.max(0, num(input.radius, 0));
  if (input.opacity != null) s.opacity = Math.min(1, Math.max(0, num(input.opacity, 1)));
  if (input.rotation != null) s.rotation = num(input.rotation, 0);
  if (input.text != null) s.text = String(input.text).slice(0, 4000);
  if (input.fontSize != null) s.fontSize = Math.max(4, num(input.fontSize, s.fontSize ?? 16));
  if (input.fontWeight != null) s.fontWeight = num(input.fontWeight, 400);
  if (input.color != null) s.color = color(input.color, s.color ?? '#141414');
  if (['left', 'center', 'right'].includes(input.align)) s.align = input.align;
  if (input.name) s.name = String(input.name).slice(0, 120);
  // Lines, arrows and paths: points relative to the box's top-left.
  if (['line', 'arrow', 'path'].includes(type)) {
    const pts = Array.isArray(input.points) && input.points.length >= 2 ? input.points.map(([px, py]) => [num(px, 0), num(py, 0)]) : [[0, 0], [s.width, s.height]];
    s.points = pts;
  }
  return s;
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Shapes can be patched through the generic item route, so every value is escaped here.
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// One shape as SVG markup, in board coordinates.
export function shapeSvg(raw) {
  const s = { ...raw, fill: esc(raw.fill ?? 'none'), stroke: esc(raw.stroke ?? 'none'), color: esc(raw.color ?? '#141414'), strokeWidth: n(raw.strokeWidth), fontSize: n(raw.fontSize), fontWeight: n(raw.fontWeight) || 400, x: n(raw.x), y: n(raw.y), width: n(raw.width), height: n(raw.height), radius: n(raw.radius), rotation: n(raw.rotation), opacity: raw.opacity == null ? null : n(raw.opacity), points: (raw.points ?? []).map(([a, b]) => [n(a), n(b)]) };
  const op = s.opacity != null && s.opacity < 1 ? ` opacity="${s.opacity}"` : '';
  const rot = s.rotation ? ` transform="rotate(${s.rotation} ${s.x + s.width / 2} ${s.y + s.height / 2})"` : '';
  const paint = `fill="${s.fill ?? 'none'}" stroke="${s.stroke ?? 'none'}" stroke-width="${s.strokeWidth ?? 0}"`;
  const pts = (s.points ?? []).map(([px, py]) => `${s.x + px},${s.y + py}`).join(' ');
  switch (s.type) {
    case 'rect': return `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="${s.radius ?? 0}" ${paint}${op}${rot}/>`;
    case 'ellipse': return `<ellipse cx="${s.x + s.width / 2}" cy="${s.y + s.height / 2}" rx="${s.width / 2}" ry="${s.height / 2}" ${paint}${op}${rot}/>`;
    case 'line': case 'path': return `<polyline points="${pts}" fill="none" stroke="${s.stroke}" stroke-width="${s.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${op}${rot}/>`;
    case 'arrow': {
      const [[ax, ay], [bx, by]] = [s.points[0], s.points.at(-1)];
      const ang = Math.atan2(by - ay, bx - ax);
      const L = 6 + (s.strokeWidth ?? 2) * 3;
      const hx = s.x + bx;
      const hy = s.y + by;
      const head = [ang + 2.6, ang - 2.6].map((a) => `${hx + L * Math.cos(a)},${hy + L * Math.sin(a)}`);
      return `<g${op}${rot} stroke="${s.stroke}" stroke-width="${s.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none"><polyline points="${pts}"/><polyline points="${head[0]} ${hx},${hy} ${head[1]}"/></g>`;
    }
    case 'text': case 'note': {
      const pad = s.type === 'note' ? 16 : 0;
      const bg = s.type === 'note' ? `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="4" fill="${s.fill}"/>` : '';
      const anchor = { left: 'start', center: 'middle', right: 'end' }[s.align ?? 'left'];
      const tx = s.align === 'center' ? s.x + s.width / 2 : s.align === 'right' ? s.x + s.width - pad : s.x + pad;
      const lines = String(s.text ?? '').split('\n').map((l, i) => `<tspan x="${tx}" dy="${i ? 1.3 : 1}em">${esc(l)}</tspan>`).join('');
      return `<g${op}${rot}>${bg}<text x="${tx}" y="${s.y + pad}" font-family="Inter, -apple-system, sans-serif" font-size="${s.fontSize}" font-weight="${s.fontWeight}" fill="${s.color}" text-anchor="${anchor}">${lines}</text></g>`;
    }
    default: return '';
  }
}

export function toSvg(shapes, pad = 16) {
  if (!shapes.length) throw new Error('Nothing to export');
  const x0 = Math.min(...shapes.map((s) => s.x)) - pad;
  const y0 = Math.min(...shapes.map((s) => s.y)) - pad;
  const x1 = Math.max(...shapes.map((s) => s.x + s.width)) + pad;
  const y1 = Math.max(...shapes.map((s) => s.y + s.height)) + pad;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}" width="${x1 - x0}" height="${y1 - y0}">${shapes.map(shapeSvg).join('')}</svg>`;
}

export default {
  name: 'draw',
  kinds: { shapes: { undoable: true } },

  server({ route, store, edit, jobs }) {
    route('POST', '/api/shapes', ({ body, req }) => {
      const list = Array.isArray(body.shapes) ? body.shapes : [body];
      if (!list.length) throw new Error('shapes is empty');
      const made = list.map(shape); // validate all before changing anything
      return edit(req, made.length > 1 ? `Draw ${made.length}` : `Draw ${made[0].type}`, () => {
        store.board.shapes.push(...made);
        return { shapes: made };
      });
    });

    route('GET', '/api/shapes/svg', ({ url }) => {
      const ids = new Set((url.searchParams.get('ids') ?? '').split(',').filter(Boolean));
      const list = store.board.shapes.filter((s) => !ids.size || ids.has(s.id));
      return { __raw: Buffer.from(toSvg(list)), type: 'image/svg+xml' };
    });

    // A sticky note as a request to an agent, with the frame it sits on or next to.
    route('POST', '/api/shapes/:id/send', ({ params }) => {
      const s = store.board.shapes.find((x) => x.id === params.id);
      if (!s) throw new Error(`No shape ${params.id}`);
      if (!String(s.text ?? '').trim()) throw new Error('The note is empty');
      const cx = s.x + s.width / 2;
      const cy = s.y + s.height / 2;
      const dist = (f) => Math.hypot(Math.max(f.x - cx, 0, cx - (f.x + f.width)), Math.max(f.y - cy, 0, cy - (f.y + f.height)));
      const frame = [...store.board.frames].sort((a, b) => dist(a) - dist(b))[0];
      return jobs.start({ kind: 'ask', frameId: frame && dist(frame) < 600 ? frame.id : undefined, text: s.text });
    });
  },

  mcp({ tool, call, text, z }) {
    const shapeIn = z.object({
      type: z.enum(TYPES),
      x: z.number(), y: z.number(),
      width: z.number().optional(), height: z.number().optional(),
      fill: z.string().optional().describe('CSS color, or a note color: yellow, pink, green, blue, purple, orange, gray, white'),
      stroke: z.string().optional(), strokeWidth: z.number().optional(), radius: z.number().optional(),
      opacity: z.number().optional(), rotation: z.number().optional(),
      text: z.string().optional(), fontSize: z.number().optional(), fontWeight: z.number().optional(), color: z.string().optional(),
      align: z.enum(['left', 'center', 'right']).optional(),
      points: z.array(z.tuple([z.number(), z.number()])).optional().describe('line/arrow/path: points relative to x, y'),
      name: z.string().optional(),
    });
    tool('loupe_draw', {
      title: 'Draw on the canvas',
      description: 'Add shapes in board coordinates: rect, ellipse, line, arrow, text, note (sticky), path. Use them to annotate frames (callouts, arrows to an element, sketches of a layout idea, notes). They are not the product: change the code for that. Edit with loupe_update, remove with loupe_remove.',
      inputSchema: { shapes: z.array(shapeIn).min(1) },
    }, async ({ shapes }) => text(await call('POST', '/api/shapes', { shapes })));
  },
};
