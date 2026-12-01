import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { bad, keyPart, noChange, string } from './store.mjs';

const derive = promisify(scrypt);
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 };
export const username = value => string(value, 80).toLowerCase();
export const studentKey = value => keyPart(String(value).toLowerCase());
export const profile = ({ exam_pass, exam_pass_hash, ...fields }) => fields;

function passwordInput(value) {
  if (typeof value !== 'string' || !value.length || value.length > 240) bad('Enter a valid password.');
  return value;
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 32, passwordOptions);
  return `scrypt-v1:${salt}:${hash.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  if (typeof stored !== 'string' || !/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(stored)) return false;
  const [, salt, expected] = stored.split(':');
  return same(Buffer.from(expected, 'hex'), await derive(password, salt, 32, passwordOptions));
}

export function usableSessionSecret() {
  return typeof process.env.APP_SECRET === 'string' && process.env.APP_SECRET.length >= 32;
}

function signature(body) {
  if (!usableSessionSecret()) bad('Authentication is awaiting server configuration.', 503);
  return createHmac('sha256', process.env.APP_SECRET).update(body).digest('base64url');
}

export function sign(payload, duration = 8 * 3600_000) {
  const data = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + duration })).toString('base64url');
  return `${data}.${signature(data)}`;
}

export function verify(token) {
  if (typeof token !== 'string' || token.length > 4000 || !usableSessionSecret()) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 2 || !same(Buffer.from(parts[1]), Buffer.from(signature(parts[0])))) return null;
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

const allPermissions = ['admissions', 'classes', 'exams', 'people', 'content', 'reports', 'settings'];
export const adminPermissions = allPermissions;
const fallbackAdmin = () => username(process.env.ADMIN_USERNAME || 'admin');

export function identity(db) {
  const { read, change } = db;

  async function limit(scope, req, subject = '', max = 8, windowMs = 900_000) {
    const ip = req.headers.get('x-nf-client-connection-ip') || 'local';
    const digest = signature(`${scope}|${ip}|${subject}`);
    const key = `rate:${digest}`;
    await change(key, null, record => {
      const current = record?.until > Date.now() ? record : { until: Date.now() + windowMs, count: 0 };
      if (current.count >= max) bad('Too many requests. Wait and try again.', 429);
      return { ...current, count: current.count + 1 };
    });
  }

  async function adminAccount(id) {
    const key = 'account:admin:' + keyPart(id);
    let record = await read(key);
    if (!record && id === fallbackAdmin()) {
      const hash = process.env.ADMIN_PASSWORD_HASH;
      if (!hash) bad('Administrator sign-in is awaiting server configuration.', 503);
      record = await change(key, null, old => old ?? { id, hash, version: 1, permissions: allPermissions, owner: true });
    }
    return record;
  }

  async function loginAdmin(b, req) {
    const id = username(b.username) || fallbackAdmin();
    const password = passwordInput(b.password);
    await limit('admin-login', req);
    const record = await adminAccount(id);
    if (!record || record.disabled || !await checkPassword(password, record.hash)) bad('Incorrect administrator username or password.', 401);
    return { token: sign({ role: 'admin', id, version: record.version }, 6 * 3600_000), id, permissions: record.permissions };
  }

  async function loginStudent(b, req) {
    const id = username(b.id);
    const pw = passwordInput(b.pw);
    await limit('student-login', req, id);
    await limit('student-login-ip', req, '', 35);
    const list = await read('admissions', []);
    const row = list.find(a => a.exam_id && String(a.exam_id).toLowerCase() === id && !a.archived);
    const legacy = typeof row?.exam_pass === 'string' && same(Buffer.from(row.exam_pass), Buffer.from(pw));
    if (!row || !(row.exam_pass_hash ? await checkPassword(pw, row.exam_pass_hash) : legacy)) bad('Incorrect Student ID or password.', 401);
    if (!row.exam_pass_hash && legacy) {
      const hash = await hashPassword(pw);
      await change('admissions', [], old => old.map(a => {
        if (a.id !== row.id || a.exam_pass_hash || a.exam_pass !== row.exam_pass) return a;
        const { exam_pass, ...keep } = a;
        return { ...keep, exam_pass_hash: hash };
      }));
    }
    return {
      row,
      token: sign({ role: 'student', sid: row.exam_id, version: row.auth_version || 0 })
    };
  }

  async function loginParent(b, req) {
    const id = username(b.id);
    const pw = passwordInput(b.pw);
    await limit('parent-login', req, id);
    await limit('parent-login-ip', req, '', 35);
    const row = await read('account:parent:' + keyPart(id));
    if (!row || row.disabled || !await checkPassword(pw, row.hash)) bad('Incorrect Parent ID or password.', 401);
    return { token: sign({ role: 'parent', id, version: row.version }), id };
  }

  async function admin(token, permission) {
    const data = verify(token);
    if (data?.role !== 'admin') bad('Sign in as an administrator.', 401);
    const row = await adminAccount(data.id);
    if (!row || row.disabled || row.version !== data.version) bad('Your session expired. Sign in again.', 401);
    if (permission && !row.permissions.includes(permission)) bad('Your account does not have permission for this section.', 403);
    return row;
  }

  async function student(token) {
    const data = verify(token);
    if (data?.role !== 'student') bad('Sign in as a student.', 401);
    const row = (await read('admissions', [])).find(a => a.exam_id === data.sid && !a.archived);
    if (!row || (row.auth_version || 0) !== data.version) bad('Your session expired. Sign in again.', 401);
    return row;
  }

  async function parent(token) {
    const data = verify(token);
    if (data?.role !== 'parent') bad('Sign in as a parent.', 401);
    const row = await read('account:parent:' + keyPart(data.id));
    if (!row || row.disabled || row.version !== data.version) bad('Your session expired. Sign in again.', 401);
    return row;
  }

  async function changePassword(b) {
    const row = await admin(b.token);
    const next = passwordInput(b.next);
    if (next.length < 12) bad('Use at least 12 characters for your new password.');
    if (!await checkPassword(passwordInput(b.current), row.hash)) bad('Incorrect current password.', 403);
    const hash = await hashPassword(next);
    const updated = await change('account:admin:' + keyPart(row.id), null, old => {
      if (old?.version !== row.version) bad('The password changed. Sign in again.', 409);
      return { ...old, hash, version: old.version + 1 };
    });
    await db.audit(row.id, 'admin.password.changed');
    return { token: sign({ role: 'admin', id: updated.id, version: updated.version }, 6 * 3600_000) };
  }

  return { loginAdmin, loginStudent, loginParent, admin, student, parent, limit, changePassword };
}
