import { database, HttpError } from '../lib/store.mjs';
import { identity } from '../lib/auth.mjs';
import { examination } from '../lib/exams.mjs';
import { googleIntegration } from '../lib/google.mjs';
import { platform } from '../lib/platform.mjs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
}

export function makeServices(store, fetcher = fetch) {
  const db = database(store);
  const auth = identity(db);
  const exams = examination(db, auth);
  const google = googleIntegration(db, auth, fetcher);
  const app = platform(db, auth, exams, google, fetcher);
  const actions = {
    adminLogin: auth.loginAdmin, parentLogin: auth.loginParent, adminChangePassword: auth.changePassword,
    googleConnect: google.start, googleDisconnect: google.disconnect, ...exams.actions, ...app.actions
  };

  async function handle(req) {
    const url = new URL(req.url);
    let action = '';
    try {
      if (req.method === 'GET' && url.searchParams.get('google') === 'callback') {
        try { return await google.complete(req); } catch (error) {
          console.error('DCC Google OAuth failed', error.status || error.name);
          return google.redirect('error');
        }
      }
      if (req.method === 'GET' && url.searchParams.has('video')) return await app.stream(req, url.searchParams.get('video'));
      if (req.method !== 'POST') return json({ error: 'POST only.' }, 405);
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin && origin !== process.env.SITE_URL?.replace(/\/$/, '')) return json({ error: 'Origin is not allowed.' }, 403);
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) return json({ error: 'JSON is required.' }, 415);
      if (Number(req.headers.get('content-length')) > 5_620_000) return json({ error: 'Request is too large.' }, 413);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Invalid JSON.' }, 400); }
      action = body?.action;
      if (typeof action !== 'string' || !Object.hasOwn(actions, action)) return json({ error: 'Unknown action.' }, 400);
      const result = await actions[action](body, req);
      return result instanceof Response ? result : json(result);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('DCC request failed', action, error.name, error.code || '');
      return json({ error: error instanceof HttpError ? error.message : 'The server could not finish this request.' }, error instanceof HttpError ? error.status : 500);
    }
  }

  return { handle, scheduled: app.scheduled };
}

export function makeApi(store, fetcher) {
  return makeServices(store, fetcher).handle;
}

export default async function handler(req) {
  const { getStore } = await import('@netlify/blobs');
  return makeApi(getStore({ name: 'dcc', consistency: 'strong' }))(req);
}
