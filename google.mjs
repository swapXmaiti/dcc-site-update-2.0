import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { bad, iso, keyPart, noChange, string, uid } from './store.mjs';
import { sign, verify } from './auth.mjs';

const googleKey = 'integration:google:v1';
const driveRoot = 'https://www.googleapis.com/drive/v3/';
const meetRoot = 'https://meet.googleapis.com/v2/';
const scopes = [
  'openid', 'email', 'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/meetings.space.readonly'
];
const settingsScope = 'https://www.googleapis.com/auth/meetings.space.settings';
const cookieName = 'dcc_google_oauth';
let cachedAccess;
const base = () => (process.env.SITE_URL || process.env.URL || '').replace(/\/$/, '');
const callback = () => base() + '/.netlify/functions/api?google=callback';
const configured = () => Boolean(base() && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && /^[a-fA-F\d]{64}$/.test(process.env.GOOGLE_TOKEN_KEY || ''));
const googleId = val => {
  const id = string(val, 180, 'Drive file ID', true).replace(/^files\//, '');
  if (!/^[A-Za-z0-9_-]{6,170}$/.test(id)) bad('Enter a valid Drive file ID.');
  return id;
};
const cookie = (value, seconds) => `${cookieName}=${value}; Path=/.netlify/functions/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;

function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.GOOGLE_TOKEN_KEY, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(x => x.toString('base64url')).join('.');
}

function open(value) {
  try {
    const [iv, tag, data] = value.split('.').map(part => Buffer.from(part, 'base64url'));
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.GOOGLE_TOKEN_KEY, 'hex'), iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
  } catch {
    bad('The Drive token could not be read. Reconnect Google Drive.', 503);
  }
}

async function tokenExchange(params, fetcher) {
  const form = new URLSearchParams({
    ...params, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET
  });
  const response = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST', body: form, signal: AbortSignal.timeout(9000) });
  if (!response.ok) bad('Google refused authentication. Reconnect Drive and review consent.', 502);
  return response.json();
}

export function meetUrl(value) {
  const raw = string(value, 250, 'Google Meet URL', true);
  let url;
  try { url = new URL(raw); } catch { bad('Paste a complete Google Meet URL.'); }
  if (url.origin !== 'https://meet.google.com' || url.username || url.password || !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)) bad('Use a Google Meet link containing a meeting code.');
  return url.origin + url.pathname.replace(/\/$/, '');
}

export function googleIntegration(db, auth, fetcher = fetch) {
  const { read, change, store } = db;

  async function access() {
    if (!configured()) bad('Google Drive integration is awaiting server configuration.', 503);
    const record = await read(googleKey);
    if (!record?.refreshToken) bad('Connect Google Drive first.', 409);
    if (cachedAccess?.id === record.id && cachedAccess.until > Date.now()) return cachedAccess;
    const result = await tokenExchange({ grant_type: 'refresh_token', refresh_token: open(record.refreshToken) }, fetcher);
    cachedAccess = { id: record.id, token: result.access_token, until: Date.now() + Math.max(0, (result.expires_in || 60) - 30) * 1000 };
    return cachedAccess;
  }

  async function request(path, options = {}, accessToken) {
    const token = accessToken || (await access()).token;
    const headers = { Authorization: 'Bearer ' + token, ...options.headers };
    return fetcher(path, { ...options, headers, signal: options.signal || AbortSignal.timeout(12000) });
  }

  async function json(path, options, accessToken) {
    const response = await request(path, options, accessToken);
    if (!response.ok) bad(
      response.status === 403 ? 'Google denied access. Check the selected account, consent and Workspace settings.'
        : response.status === 404 ? 'Google could not find this file, meeting or recording.'
          : 'Google is temporarily unavailable.',
      response.status === 404 ? 404 : 502
    );
    return response.json();
  }

  async function paginate(path, property, maxPages = 6) {
    const items = [];
    let pageToken;
    for (let index = 0; index < maxPages; index++) {
      const url = new URL(path);
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const page = await json(url);
      items.push(...(page[property] || []));
      pageToken = page.nextPageToken;
      if (!pageToken) return items;
    }
    bad('Google returned too many results. Use a narrower date range or link a Drive file directly.', 409);
  }

  async function file(id) {
    const fileId = googleId(id);
    const info = await json(driveRoot + 'files/' + fileId + '?fields=id,name,mimeType,trashed,createdTime,ownedByMe,capabilities(canDownload),videoMediaMetadata(durationMillis),size');
    if (info.trashed || !info.ownedByMe || info.capabilities?.canDownload === false || !/^video\/(mp4|webm)$/.test(info.mimeType)) {
      bad('Choose a private MP4 or WebM recording owned by the connected Drive account.');
    }
    await privateFile(fileId);
    return {
      fileId, title: info.name, mimeType: info.mimeType, createdAt: info.createdTime,
      duration: Math.round(Number(info.videoMediaMetadata?.durationMillis || 0) / 1000), size: Number(info.size) || 0
    };
  }

  async function privateFile(fileId) {
    const permissions = await paginate(driveRoot + 'files/' + fileId + '/permissions?fields=nextPageToken,permissions(role,type)&pageSize=100', 'permissions');
    if (!permissions.length || permissions.some(p => p.role !== 'owner' || p.type !== 'user')) {
      bad('Set the recording to Restricted and remove direct sharing in Drive before making it playable here.', 403);
    }
  }

  async function start(b) {
    const admin = await auth.admin(b.token, 'classes');
    if (!configured()) bad('Google OAuth requires server configuration.', 503);
    const id = uid(), proof = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const enabled = process.env.GOOGLE_MEET_ENABLE_AUTORECORD === 'true';
    const scope = [...scopes, ...(enabled ? [settingsScope] : [])];
    const key = 'oauth:' + id;
    await store.setJSON(key, {
      proof: createHash('sha256').update(proof).digest('hex'),
      verifier: seal(verifier), owner: admin.id, version: admin.version, expires: Date.now() + 10 * 60_000
    }, { onlyIfNew: true });
    const qs = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: callback(), response_type: 'code',
      access_type: 'offline', prompt: 'select_account consent', scope: scope.join(' '),
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      state: sign({ role: 'oauth', id }, 600_000)
    });
    return new Response(JSON.stringify({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + qs }),
      { headers: { 'content-type': 'application/json', 'set-cookie': cookie(proof, 600), 'cache-control': 'no-store' } });
  }

  async function complete(req) {
    const url = new URL(req.url);
    const state = verify(url.searchParams.get('state'));
    const proof = (req.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!configured() || !state || state.role !== 'oauth' || !proof || !url.searchParams.get('code')) bad('Google connection was cancelled or expired.', 400);
    const key = 'oauth:' + state.id;
    const row = await read(key);
    if (!row || row.used || row.expires < Date.now() || createHash('sha256').update(proof).digest('hex') !== row.proof) bad('Google connection expired.', 400);
    const admin = await auth.admin(sign({ role: 'admin', id: row.owner, version: row.version }, 60000), 'classes');
    await change(key, null, prev => {
      if (!prev || prev.used) bad('Google connection already completed.', 409);
      return { expires: prev.expires, used: true };
    });
    const token = await tokenExchange({
      code: url.searchParams.get('code'), grant_type: 'authorization_code',
      redirect_uri: callback(), code_verifier: open(row.verifier)
    }, fetcher);
    if (!token.refresh_token || !token.access_token) bad('Google did not supply offline Drive access. Reconnect and grant consent.', 502);
    const account = await json('https://openidconnect.googleapis.com/v1/userinfo', {}, token.access_token);
    await store.setJSON(googleKey, {
      id: uid(), account: account.email, refreshToken: seal(token.refresh_token),
      scopes: String(token.scope || '').split(' '), at: iso()
    });
    await db.audit(admin.id, 'google.connected');
    return redirect('connected');
  }

  function redirect(outcome) {
    if (!base()) return new Response('Google Drive is awaiting configuration.', { status: 503 });
    return new Response(null, {
      status: 303,
      headers: { location: base() + '/?portal=admin&google=' + outcome, 'set-cookie': cookie('', 0), 'cache-control': 'no-store' }
    });
  }

  async function status() {
    const current = await read(googleKey);
    return {
      configured: configured(), connected: !!current?.refreshToken, account: current?.account,
      recordingSettings: process.env.GOOGLE_MEET_ENABLE_AUTORECORD === 'true' && !!current?.scopes?.includes(settingsScope)
    };
  }

  async function disconnect(b) {
    const admin = await auth.admin(b.token, 'classes');
    await change(googleKey, null, current => current ? { id: uid(), disconnectedAt: iso() } : noChange);
    await db.audit(admin.id, 'google.disconnected');
    return {};
  }

  async function room(link) {
    const code = link.split('/').pop();
    return json(meetRoot + 'spaces/' + code);
  }

  async function recordingSettings(b, live) {
    const connection = await status();
    const space = await room(live.meet);
    let value = space.config?.artifactConfig?.recordingConfig?.autoRecordingGeneration;
    if (b.enable === true) {
      if (!connection.recordingSettings) bad('Enable the optional Meet settings scope and reconnect Google first.', 409);
      const mask = 'config.artifactConfig.recordingConfig.autoRecordingGeneration';
      const result = await json(meetRoot + space.name + '?updateMask=' + mask, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: { artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } } })
      });
      value = result.config?.artifactConfig?.recordingConfig?.autoRecordingGeneration;
    }
    return { state: value === 'ON' ? 'on' : value === 'OFF' ? 'off' : 'unknown', canConfigure: connection.recordingSettings };
  }

  async function recordings(live) {
    const space = await room(live.meet);
    const url = new URL(meetRoot + 'conferenceRecords');
    const from = new Date(Date.parse(live.startAt) - 4 * 3600_000).toISOString();
    const until = new Date(Date.parse(live.endAt) + 4 * 3600_000).toISOString();
    url.searchParams.set('filter', `space.name = "${space.name}" AND start_time >= "${from}" AND start_time <= "${until}"`);
    const meetings = await paginate(url, 'conferenceRecords');
    const media = (await Promise.all(meetings.map(meeting => paginate(meetRoot + meeting.name + '/recordings', 'recordings')))).flat();
    return media.filter(r => r.state === 'FILE_GENERATED' && r.driveDestination?.file);
  }

  async function media(fileId, range) {
    const id = googleId(fileId);
    await privateFile(id);
    const response = await request(driveRoot + 'files/' + id + '?alt=media', { headers: { Range: range } });
    if (![206, 416].includes(response.status)) bad('The recording cannot be played. Ask your teacher to check Drive.', 502);
    return response;
  }

  return { start, complete, redirect, disconnect, status, file, recordings, recordingSettings, media };
}
