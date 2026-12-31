/**
 * Keep API requests separate from the SPA fallback on Vercel.
 * The ERP backend currently runs as a persistent Express + SQLite service and
 * is not part of this static Vercel deployment. Return an explicit JSON error
 * instead of index.html so the client can keep the page mounted and explain
 * the missing backend.
 */
export default {
  fetch() {
    return Response.json(
      {
        error: {
          code: 'ERP_API_NOT_CONFIGURED',
          message: 'The ERP backend is not connected to this Vercel deployment.',
        },
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  },
};
