import { randomUUID } from 'node:crypto';

export class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const bad = (message, status) => { throw new HttpError(message, status); };
export const keyPart = value => encodeURIComponent(String(value));
export const iso = () => new Date().toISOString();
export const uid = () => randomUUID();

export function string(value, max = 200, label = 'Value', required = false) {
  if (typeof value !== 'string' && value != null) bad(`${label} must be text.`);
  const text = (value ?? '').trim();
  if ((required && !text) || text.length > max) bad(`${label} must be ${required ? '1 to ' : 'at most '}${max} characters.`);
  return text;
}

export function number(value, min, max, label, integer = true) {
  const n = Number(value);
  if (value === '' || value == null || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    bad(`${label} must be between ${min} and ${max}.`);
  }
  return n;
}

export function date(value, label = 'Date') {
  const ms = Date.parse(string(value, 35, label, true));
  if (!Number.isFinite(ms)) bad(`${label} is invalid.`);
  return new Date(ms).toISOString();
}

export const noChange = Symbol('no change');

export function database(store) {
  async function read(key, fallback = null) {
    return (await store.get(key, { type: 'json' })) ?? fallback;
  }

  async function change(key, fallback, transform) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const record = await store.getWithMetadata(key, { type: 'json' });
      const before = record?.data ?? structuredClone(fallback);
      const after = await transform(before);
      if (after === noChange) return before;
      const result = await store.setJSON(key, after, record ? { onlyIfMatch: record.etag } : { onlyIfNew: true });
      if (result.modified) return after;
    }
    bad('The record changed on another device. Please retry.', 409);
  }

  async function rows(prefix) {
    const result = [];
    for await (const page of store.list({ prefix, paginate: true })) {
      const list = await Promise.all(page.blobs.map(blob => read(blob.key)));
      result.push(...list.filter(Boolean));
    }
    return result;
  }

  async function audit(actor, action, target = '') {
    try {
      await store.setJSON(`audit:${Date.now()}:${uid()}`, { at: iso(), actor, action, target: String(target) });
    } catch (error) {
      console.error('DCC audit write failed', action, error.name);
    }
  }

  return { store, read, change, rows, audit };
}
