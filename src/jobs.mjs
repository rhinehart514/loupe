// Agent jobs: a button on the canvas starts a headless Claude Code agent with Loupe, Mobbin
// and 21st.dev connected. It works through the same MCP tools you'd use interactively,
// and its activity streams onto the canvas while it runs.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_BIN = path.join(HERE, '..', 'bin', 'loupe-mcp.mjs');

const run = promisify(execFile);
const git = (cwd, args, env) => run('git', args, { cwd, maxBuffer: 256 << 20, ...(env ? { env: { ...process.env, ...env } } : {}) }).then((r) => r.stdout);
const tail = (s) => String(s).trim().split('\n').slice(-3).join(' ').slice(-400);

// Jobs that can edit your checkout. Each records its own patch so you can review and revert it.
const REVIEWED = new Set(['fix', 'ask', 'use-21st']);

// The working tree (tracked and untracked, minus ignored files) as a git tree object, without
// touching your index or staging anything: `git add -A` runs against a copy of the index.
// Copying it (rather than starting empty) means unchanged files aren't hashed again.
async function snapshot(top) {
  const index = path.resolve(top, (await git(top, ['rev-parse', '--git-path', 'index'])).trim());
  const tmp = path.join(os.tmpdir(), `loupe-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    if (fs.existsSync(index)) fs.copyFileSync(index, tmp);
    await git(top, ['add', '-A'], { GIT_INDEX_FILE: tmp });
    return (await git(top, ['write-tree'], { GIT_INDEX_FILE: tmp })).trim();
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const shellQuote = (s) => (/^[\w./~-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
export const resumeCommand = (job) => (job.sessionId ? `cd ${shellQuote(job.cwd)} && claude --resume ${job.sessionId}` : null);

const REF_TOOLS = ['mcp__loupe__*', 'mcp__mobbin__*', 'mcp__21st__search', 'Read', 'Grep', 'Glob'];
const CODE_TOOLS = [...REF_TOOLS, 'mcp__21st__get_component', 'Edit', 'Write', 'MultiEdit', 'Bash'];

// The user's own 21st.dev server entry may be project-scoped (pending approval in headless
// runs). Read it at run time from their config so the key never leaves where it already lives.
function userServer(name) {
  const home = os.homedir();
  const sources = [
    () => JSON.parse(fs.readFileSync(path.join(home, '.mcp.json'), 'utf8')).mcpServers?.[name],
    () => {
      const cfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
      return cfg.mcpServers?.[name] ?? cfg.projects?.[home]?.mcpServers?.[name];
    },
  ];
  for (const read of sources) {
    try { const s = read(); if (s) return s; } catch { /* not there */ }
  }
  return null;
}

const describeFrame = (f) => `"${f.name}" (id ${f.id}, path ${f.path}, ${f.width}×${f.height}, target ${f.target})${f.note ? ` — note: ${f.note}` : ''}`;

function flowContext(board, frame) {
  const flow = board.frames.filter((f) => f.group === frame.group && Math.abs(f.y - frame.y) < 4).sort((a, b) => a.x - b.x);
  const steps = flow.map((f, i) => `  ${i + 1}. ${describeFrame(f)}`).join('\n');
  const edges = board.edges.filter((e) => flow.some((f) => f.id === e.from)).map((e) => {
    const a = board.frames.find((f) => f.id === e.from);
    const b = board.frames.find((f) => f.id === e.to);
    return `  ${a?.name} → ${b?.name}${e.label ? ` via "${e.label}"` : ''}`;
  }).join('\n');
  return { flow, text: `Flow "${frame.group}":\n${steps}${edges ? `\nConnections:\n${edges}` : ''}` };
}

const CRAFT = 'Judge from the images, not the metadata. Keep only work at the craft bar of Linear, Stripe, Airbnb, Arc, Things or Apple: clear hierarchy, purposeful composition, real content. Skip generic templates. Prefer distinct approaches over three versions of the same idea.';

export const KINDS = {
  'mobbin-flows': {
    title: 'Mobbin flows',
    tools: REF_TOOLS,
    prompt: ({ board, frame }) => {
      const { flow, text } = flowContext(board, frame);
      const anchor = flow[0] ?? frame;
      const platform = frame.width >= 768 ? 'web' : 'ios';
      return `You are filling a Loupe design canvas with reference flows from Mobbin.

${text}

1. Look at the flow with loupe_screenshot (start with ${anchor.id}; check others if the job isn't clear). Work out the job the person is doing in this flow, in plain words.
2. Search Mobbin with mcp__mobbin__search_flows: platform "${platform}", output_destination "design_tool", output_tool "Loupe", limit 6. Try two or three phrasings of the job if the first is weak.
3. ${CRAFT} Choose the 3 strongest flows from different apps.
4. For each chosen flow, call loupe_add_refs once with every screen in order (max 8): url = the screen's image_url, caption = "<App> · <n>/<total> — <what this screen does, 3–6 words>", source "Mobbin", sourceUrl = the flow's mobbin_url, near "${anchor.id}", row = the app name, step = position, width ${platform === 'web' ? Math.min(anchor.width, 1440) : 390}.
5. End with at most 4 short lines: what the best of these do that this flow doesn't. Concrete, about structure and steps, no adjectives.`;
    },
  },
  'mobbin-screens': {
    title: 'Mobbin screens',
    tools: REF_TOOLS,
    prompt: ({ frame }) => {
      const platform = frame.width >= 768 ? 'web' : 'ios';
      return `You are filling a Loupe design canvas with reference screens from Mobbin for one state of a product.

Frame: ${describeFrame(frame)}

1. loupe_screenshot ${frame.id} and work out what this screen is for and what state it's in (empty, list, detail, form, error…).
2. mcp__mobbin__search_screens: platform "${platform}", mode "deep", limit 16, output_destination "design_tool", output_tool "Loupe". Describe the screen's job, not its look.
3. ${CRAFT} Keep the best 6.
4. loupe_add_refs with all 6 in one call: url = image_url, caption = "<App> — <what's notable, 3–8 words>", source "Mobbin", sourceUrl = mobbin_url, near "${frame.id}", row "Mobbin screens", width ${platform === 'web' ? 960 : 390}.
5. End with at most 4 short lines on what these do that this screen doesn't.`;
    },
  },
  '21st': {
    title: '21st.dev components',
    tools: REF_TOOLS,
    prompt: ({ frame, comment }) => `You are putting 21st.dev component candidates on a Loupe design canvas.

Frame: ${describeFrame(frame)}
${comment ? `The person pointed at an element: <${comment.element?.tag}> "${comment.element?.text ?? ''}" (selector ${comment.selector}) and said: "${comment.text}"` : 'Look at the whole screen and pick the one component that most needs to be better.'}

1. loupe_screenshot ${frame.id}. Identify the component in question and what it must do for the person here. Read the repo's DESIGN.md or design tokens if present so you know the product's style.
2. mcp__21st__search with type "component", limit 16. Search by what the component does. Try two phrasings.
3. Look at the previewUrl images with loupe_view_image (batches of 6) and judge them. Keep 4–6 that fit this product's style and job; drop anything decorative or generic.
4. loupe_add_refs in one call: url = previewUrl, caption = "<name> — <why it fits, 4–8 words>", source "21st.dev", sourceUrl = url, near "${frame.id}", row "21st.dev", width 640, component = { id, name, install: installCommand }.
5. End with one line per candidate on how it would change this screen. Do not fetch component code.`,
  },
  'use-21st': {
    title: 'Use 21st.dev component',
    tools: CODE_TOOLS,
    prompt: ({ frame, ref }) => `Integrate a 21st.dev component into the real product code. The canvas frame hot-reloads, so the person watches it change.

Frame: ${describeFrame(frame)}
Component: ${ref.component?.name ?? ref.caption} (21st id ${ref.component?.id}, ${ref.sourceUrl})

1. loupe_screenshot ${frame.id}. Find the code that renders this route (${frame.path}) and the part this component should replace or improve (caption: "${ref.caption}").
2. mcp__21st__get_component with id ${ref.component?.id} for the source. If it's locked or not found, stop and say so.
3. Rebuild it inside this codebase's conventions: its own components, tokens, styling system and file layout. Do not paste foreign styles. Keep it accessible.
4. Wire it in, then loupe_screenshot ${frame.id} again and look. Fix what reads as generic or off-system.
5. End with what changed, file by file, in a few lines.`,
  },
  fix: {
    title: 'Fix note',
    tools: CODE_TOOLS,
    prompt: ({ frame, comment }) => `Fix a design note in the real product code. The canvas frame hot-reloads.

Frame: ${describeFrame(frame)}
Note (id ${comment.id}) on <${comment.element?.tag}> "${comment.element?.text ?? ''}", selector ${comment.selector}, path ${comment.path}:
"${comment.text}"
${comment.replies.length ? `Thread:\n${comment.replies.map((r) => `- ${r.author}: ${r.text}`).join('\n')}` : ''}

1. loupe_screenshot ${frame.id}. Find the code that renders that element.
2. Make the change the note asks for, in this codebase's conventions and design tokens. Think about the person using the screen, not just the literal words.
3. loupe_screenshot again and look at it. Iterate until it's right.
4. loupe_reply ${comment.id} with what you changed in one or two sentences, resolve true.`,
  },
  variation: {
    title: 'Variation',
    tools: CODE_TOOLS,
    prompt: ({ frame, text, variation: v }) => `You're making one of ${v.of} variations of a screen, side by side on Loupe, a canvas of the live product. You are in your own git worktree (a full copy of the repo on branch ${v.branch}); your edits hot-reload only in your frame. The person compares the variations and keeps one.

Your frame: ${describeFrame(frame)}
The original it starts from: ${v.sourceFrameId}

Request: ${text}
Direction: ${v.mode === 'layout' ? 'Layout. Change structure, hierarchy and composition; keep the visual style and tokens.' : v.mode === 'style' ? 'Style. Keep the structure; change type, color, spacing, surfaces and detail within the design system.' : 'Creative. Anything goes that serves the person using this screen; be bold.'}
You are variation ${v.n} of ${v.of}. ${v.n === 1 ? 'Take the most direct answer to the request.' : v.n === 2 ? 'Take a clearly different approach from the obvious one.' : 'Take the most different approach that still works.'}

1. loupe_screenshot ${frame.id}. Find the code that renders ${frame.path}. Read DESIGN.md or the design tokens if present.
2. Change the code in this worktree only. Use the codebase's own components and tokens.
3. loupe_screenshot ${frame.id} again and judge it. Iterate until it's right.
4. Don't commit. End with 2–3 lines: what this variation does differently.`,
  },
  ask: {
    title: 'Ask',
    tools: CODE_TOOLS,
    prompt: ({ board, frame, text }) => `You're working on a product through Loupe, a canvas of live frames of the running app. Changes to code hot-reload in the frames.

${frame ? `Selected frame: ${describeFrame(frame)}\n${flowContext(board, frame).text}` : 'No frame selected.'}

Request: ${text}

Use loupe_screenshot to see frames, Mobbin and 21st.dev for references when useful (put them on the canvas with loupe_add_refs near the relevant frame), and change the code when the request calls for it. End with a short summary.`,
  },
};

export class JobRunner {
  constructor({ store, uiUrl, repo }) {
    this.store = store;
    this.uiUrl = uiUrl;
    this.repo = repo;
    this.procs = new Map();
    // Anything left "running" from a previous server run is dead.
    for (const j of store.board.jobs ?? []) if (j.status === 'running') { j.status = 'failed'; j.error = 'Loupe restarted'; }
  }

  start({ kind, frameId, commentId, refId, text, cwd, variation }) {
    const spec = KINDS[kind];
    if (!spec) throw new Error(`Unknown job kind ${kind}`);
    const board = this.store.board;
    const frame = frameId ? board.frames.find((f) => f.id === frameId) : null;
    let comment = commentId ? board.comments.find((c) => c.id === commentId) : null;
    const ref = refId ? board.refs.find((r) => r.id === refId) : null;
    if (kind !== 'ask' && !frame) throw new Error('This job needs a frame');
    if (['fix'].includes(kind) && !comment) throw new Error('This job needs a comment');
    if (kind === 'use-21st' && !ref?.component?.id) throw new Error('This reference has no 21st.dev component id');
    if ((kind === 'ask' || kind === 'variation') && !text?.trim()) throw new Error('Say what you want');

    // A question about a frame becomes a note on it, so its answer has a thread to land in.
    if (kind === 'ask' && frame && !comment) comment = this.store.addComment({ frameId: frame.id, dx: 24, dy: 24, author: 'you', text: text.trim() });

    const prompt = spec.prompt({ board, frame, comment, ref, text, variation });
    const job = this.store.addJob({
      kind,
      title: kind === 'ask' ? text.trim().slice(0, 80) : kind === 'fix' ? comment.text.trim().slice(0, 80) : kind === 'variation' ? `Variation ${variation.n} · ${text.trim().slice(0, 60)}` : spec.title,
      frameId: frame?.id ?? null,
      commentId: comment?.id ?? null,
      cwd: path.resolve(cwd ?? this.repo),
    });
    this.store.commit();
    // Replies the agent writes itself land after these.
    const repliesBefore = comment?.replies.length ?? 0;
    this.#launch(job, spec, prompt, repliesBefore).catch((e) => {
      job.status = 'failed';
      job.error = e.message;
      this.store.commit();
    });
    return job;
  }

  async #launch(job, spec, prompt, repliesBefore) {
    let review = null; // { top, base } when this job's changes are recorded
    if (REVIEWED.has(job.kind)) {
      let top = null;
      try { top = (await git(job.cwd, ['rev-parse', '--show-toplevel'])).trim(); } catch { /* not a git repo: no review for this job */ }
      if (top) {
        try { review = { top, base: await snapshot(top) }; } catch (e) { job.reviewError = `Couldn't record the starting state, so this job's changes aren't tracked: ${tail(e.stderr || e.message)}`; }
      }
    }
    if (job.status !== 'running') { this.store.commit(); return; } // cancelled while snapshotting

    const servers = { loupe: { type: 'stdio', command: process.execPath, args: [MCP_BIN], env: { LOUPE_URL: this.uiUrl } } };
    const s21 = userServer('21st');
    if (s21) servers['21st'] = s21;

    const args = [
      '-p', prompt,
      '--output-format', 'stream-json', '--verbose',
      '--mcp-config', JSON.stringify({ mcpServers: servers }),
      '--allowedTools', spec.tools.join(','),
    ];
    const proc = spawn(process.env.LOUPE_CLAUDE ?? 'claude', args, {
      cwd: job.cwd,
      env: { ...process.env, LOUPE_URL: this.uiUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.procs.set(job.id, proc);

    let buf = '';
    let stderr = '';
    let timer = null;
    const flush = () => { timer = null; this.store.commit(); };
    const touch = () => { timer ??= setTimeout(flush, 250); };
    const log = (line) => {
      job.activity.push(line.replace(/\s+/g, ' ').trim().slice(0, 220));
      job.activity = job.activity.slice(-12);
      touch();
    };

    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.session_id && job.sessionId !== ev.session_id) { job.sessionId = ev.session_id; touch(); }
        if (ev.type === 'assistant') {
          for (const c of ev.message?.content ?? []) {
            if (c.type === 'text' && c.text.trim()) log(c.text);
            if (c.type === 'tool_use') log(`→ ${toolLabel(c)}`);
          }
        } else if (ev.type === 'result') {
          job.result = ev.result ?? '';
          if (ev.is_error) job.error = ev.result || ev.subtype;
          job.cost = ev.total_cost_usd ?? null;
        }
      }
    });
    proc.stderr.on('data', (c) => { stderr = (stderr + c).slice(-2000); });
    // 'close' follows 'error' when the CLI can't start; finish once.
    let finished = false;
    const finish = async (code, err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      this.procs.delete(job.id);
      let status = job.status;
      if (status === 'running') {
        if (err) job.error = err.code === 'ENOENT' ? 'Claude Code CLI not found. Set LOUPE_CLAUDE to its path.' : err.message;
        status = job.cancelled ? 'cancelled' : code === 0 && !job.error ? 'done' : 'failed';
        if (status === 'failed' && !job.error) job.error = stderr.trim().split('\n').slice(-3).join(' ') || `Exited with ${code}`;
      }
      if (review) {
        try { await this.#record(job, review); } catch (e) { job.reviewError = `Couldn't record this job's changes: ${tail(e.stderr || e.message)}`; }
      }
      // The status changes last, in the same commit as the answer and the changes, so anything
      // watching for the job to end sees all of it.
      job.status = status;
      this.#answer(job, repliesBefore);
      job.endedAt = new Date().toISOString();
      this.store.commit();
    };
    proc.on('error', (err) => finish(null, err));
    proc.on('close', (code) => finish(code));
  }

  patchFile(jobId) {
    return path.join(this.store.dir, 'patches', `${jobId}.patch`);
  }

  // The job's own patch: the difference between the working tree when it started and now.
  // Your board directory is left out, since Loupe writes it while the job runs.
  async #record(job, { top, base }) {
    const end = await snapshot(top);
    const boardRel = path.relative(top, fs.realpathSync(this.store.dir));
    const spec = ['--', ':/', ...(boardRel && !boardRel.startsWith('..') && !path.isAbsolute(boardRel) ? [`:(top,exclude)${boardRel}`] : [])];
    const patch = await git(top, ['diff', '--binary', '--no-renames', base, end, ...spec]);
    job.files = (await git(top, ['diff', '--name-only', '--no-renames', base, end, ...spec])).split('\n').filter(Boolean);
    if (patch) {
      fs.mkdirSync(path.dirname(this.patchFile(job.id)), { recursive: true });
      fs.writeFileSync(this.patchFile(job.id), patch);
    }
  }

  // A job tied to a note always leaves its answer in the thread: if the agent didn't reply
  // itself, its result (or error) becomes the reply. The note stays unread until you open it.
  #answer(job, repliesBefore) {
    const c = job.commentId && this.store.board.comments.find((x) => x.id === job.commentId);
    if (!c || job.status === 'cancelled') return;
    const replied = c.replies.slice(repliesBefore).some((r) => r.author === 'agent');
    if (!replied) {
      if (job.status === 'done') this.store.reply(c.id, { text: job.result?.trim() || 'Done.', author: 'agent', resolve: true });
      else this.store.reply(c.id, { text: `Failed: ${job.error}`, author: 'agent' });
    }
    c.seen = false;
  }

  // Undo exactly what a job changed. git apply is all or nothing: if your later edits
  // conflict with it, nothing changes and the reason comes back.
  async revert(jobId) {
    const job = this.store.board.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error(`No job ${jobId}`);
    if (job.status === 'running') throw new Error('This job is still running');
    if (job.reverted) throw new Error('Already reverted');
    if (!job.files?.length) throw new Error('This job changed no files');
    const file = this.patchFile(job.id);
    if (!fs.existsSync(file)) throw new Error(`This job's patch is gone (${file})`);
    const top = (await git(job.cwd, ['rev-parse', '--show-toplevel'])).trim();
    try {
      await git(top, ['apply', '-R', '--whitespace=nowarn', file]);
    } catch (e) {
      throw new Error(`Couldn't revert: ${tail(e.stderr || e.message)}. Nothing was changed; the files were probably edited since.`);
    }
    job.reverted = true;
    job.revertedAt = new Date().toISOString();
    this.store.commit();
    return job;
  }

  patch(jobId) {
    const job = this.store.board.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error(`No job ${jobId}`);
    const file = this.patchFile(job.id);
    if (!fs.existsSync(file)) throw new Error('This job has no patch');
    return fs.readFileSync(file);
  }

  cancel(jobId) {
    const job = this.store.board.jobs.find((j) => j.id === jobId);
    const proc = this.procs.get(jobId);
    if (job) job.cancelled = true;
    proc?.kill('SIGTERM');
    if (job && !proc && job.status === 'running') job.status = 'cancelled';
    this.store.commit();
    return job;
  }

  stopAll() {
    for (const p of this.procs.values()) p.kill('SIGTERM');
  }
}

function toolLabel(c) {
  const name = c.name.replace(/^mcp__/, '').replace(/__/g, ' ');
  const i = c.input ?? {};
  const detail = i.query ?? i.id ?? i.file_path ?? i.pattern ?? i.command ?? (i.refs ? `${i.refs.length} refs` : i.frames ? `${i.frames.length} frames` : '');
  return detail ? `${name} · ${String(detail).slice(0, 80)}` : name;
}
