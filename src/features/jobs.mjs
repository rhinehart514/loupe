// Agent jobs started from the canvas (Mobbin, 21st.dev, fix, ask). The runner is src/jobs.mjs.
export default {
  name: 'jobs',
  server({ route, jobs }) {
    route('POST', '/api/jobs', ({ body }) => jobs.start(body));
    route('POST', '/api/jobs/:id/cancel', ({ params }) => jobs.cancel(params.id));
  },
};
