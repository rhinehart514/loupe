// Agent jobs started from the canvas (Mobbin, 21st.dev, fix, ask). The runner is src/jobs.mjs.
// Jobs that can edit code record their own patch, so you can review and revert exactly that.
import { resumeCommand } from '../jobs.mjs';

export default {
  name: 'jobs',
  server({ route, jobs }) {
    route('POST', '/api/jobs', ({ body }) => jobs.start(body));
    route('POST', '/api/jobs/:id/cancel', ({ params }) => jobs.cancel(params.id));
    route('POST', '/api/jobs/:id/revert', ({ params }) => jobs.revert(params.id));
    route('GET', '/api/jobs/:id/patch', ({ params }) => ({ __raw: jobs.patch(params.id), type: 'text/plain; charset=utf-8' }));
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_jobs', {
      title: 'List agent jobs',
      description: 'Agent jobs started from the canvas or the API, newest first: id, kind, title, status, the note it answers (commentId), the files it changed, whether it was reverted, its result or error, and the command that continues its Claude Code session in a terminal.',
      inputSchema: { status: z.enum(['running', 'done', 'failed', 'cancelled', 'all']).optional() },
    }, async ({ status = 'all' }) => {
      const { board } = await call('GET', '/api/board');
      return text((board.jobs ?? []).filter((j) => status === 'all' || j.status === status).map((j) => ({
        id: j.id, kind: j.kind, title: j.title, status: j.status, frameId: j.frameId, commentId: j.commentId,
        files: j.files, reverted: !!j.reverted, kept: !!j.kept, result: j.result, error: j.error, resume: resumeCommand(j),
      })));
    });

    tool('loupe_revert_job', {
      title: 'Revert an agent job',
      description: 'Undo exactly the changes one agent job (fix, ask, use-21st) made to the checkout, by reverse-applying the patch recorded while it ran. All or nothing: if the files were edited since and it doesn\'t apply, nothing changes and the reason is returned. The patch includes any edits made to the repo while the job ran. Find the job with loupe_jobs.',
      inputSchema: { id: z.string().describe('Job id (jb_…)') },
    }, async ({ id }) => text(await call('POST', `/api/jobs/${id}/revert`, {})));
  },
};
