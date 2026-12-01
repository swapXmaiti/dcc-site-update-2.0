export class FixtureStore {
  #records = new Map();
  #revision = 0;

  async set(key, data, options = {}) {
    const old = this.#records.get(key);
    if ((options.onlyIfNew && old) || (options.onlyIfMatch && options.onlyIfMatch !== old?.etag)) return { modified: false };
    const etag = String(++this.#revision);
    this.#records.set(key, { data: String(data), etag });
    return { modified: true, etag };
  }

  async setJSON(key, data, options) {
    return this.set(key, JSON.stringify(data), options);
  }

  async get(key, options = {}) {
    const row = this.#records.get(key);
    if (!row) return null;
    return options.type === 'json' ? JSON.parse(row.data) : row.data;
  }

  async getWithMetadata(key, options) {
    const row = this.#records.get(key);
    if (!row) return null;
    return { etag: row.etag, data: await this.get(key, options), metadata: {} };
  }

  async getMetadata(key) {
    const row = this.#records.get(key);
    return row ? { etag: row.etag, metadata: {} } : null;
  }

  list({ prefix = '', paginate = false } = {}) {
    const blobs = [...this.#records].filter(([key]) => key.startsWith(prefix)).sort().map(([key, row]) => ({ key, etag: row.etag }));
    return paginate ? (async function* () { yield { blobs, directories: [] }; })() : { blobs, directories: [] };
  }

  async delete(key) { this.#records.delete(key); }
}
