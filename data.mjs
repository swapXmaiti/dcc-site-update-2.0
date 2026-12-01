import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { getStore } from '@netlify/blobs';
import { hashPassword } from '../netlify/lib/auth.mjs';
import { database } from '../netlify/lib/store.mjs';

const mode = process.argv[2];
const file = process.argv[3];
const siteID = process.env.NETLIFY_SITE_ID;
const token = process.env.NETLIFY_AUTH_TOKEN;
if (!['check','backup','migrate'].includes(mode) || (mode !== 'check' && !file)) {
  throw new Error('Usage: node scripts/data.mjs check | backup BACKUP_PATH | migrate BACKUP_PATH');
}
if (!siteID || !token) throw new Error('Provide NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN in the process environment.');
const store = getStore({ siteID, token, name:'dcc', consistency:'strong' });
const { read, change } = database(store);
const digest = value => createHash('sha256').update(value).digest('hex');
const signature = digest('dcc|' + siteID);

async function* entries() {
  for await (const page of store.list({paginate:true})) {
    for (const blob of page.blobs) {
      const value = await store.getWithMetadata(blob.key,{type:'text'});
      if (value) yield {key:blob.key,data:value.data,metadata:value.metadata};
    }
  }
}

async function check() {
  const summary = { admissions:0, students:0, duplicateStudentIds:0, legacyCredentials:0, hashedCredentials:0,
    enquiries:0, queuedApplications:0, queuedEnquiries:0, activeExamCategories:0, reports:0, questionPdfs:0, attempts:0 };
  const rows = await read('admissions',[]);
  const seen = new Set();
  summary.admissions = rows.length;
  for (const record of rows) {
    if (!record.exam_id) continue;
    summary.students++;
    const sid = String(record.exam_id).toLowerCase();
    if (seen.has(sid)) summary.duplicateStudentIds++;
    seen.add(sid);
    if (record.exam_pass_hash) summary.hashedCredentials++;
    else if (typeof record.exam_pass === 'string') summary.legacyCredentials++;
  }
  summary.enquiries = (await read('enquiries',[])).length;
  summary.activeExamCategories = Object.values(await read('exams',{})).filter(e => e.active).length;
  for (const [prefix, field] of [['res:','reports'],['pdf:','questionPdfs'],['sess:','attempts']]) {
    for await (const page of store.list({prefix,paginate:true})) summary[field] += page.blobs.length;
  }
  for await (const page of store.list({prefix:'inbox:',paginate:true})) {
    for (const blob of page.blobs) {
      const item = await read(blob.key);
      if (item?.kind === 'admissions') summary.queuedApplications++;
      if (item?.kind === 'enquiries') summary.queuedEnquiries++;
    }
  }
  return summary;
}

if (mode === 'backup') {
  const backup = await open(file,'wx',0o600);
  let count = 0;
  const hash = createHash('sha256');
  try {
    await backup.writeFile(JSON.stringify({ format:'dcc-netlify-blobs-v1', store:'dcc', signature, at:new Date().toISOString() })+'\n');
    for await (const entry of entries()) {
      const line = JSON.stringify(entry)+'\n';
      await backup.write(line);
      hash.update(line);
      count++;
    }
    await backup.writeFile(JSON.stringify({ footer:true, count, checksum:hash.digest('hex') })+'\n');
    await backup.sync();
  } finally { await backup.close(); }
  console.log('Backed up ' + count + ' blobs.');
} else if (mode === 'check') {
  console.log(JSON.stringify(await check(),null,2));
} else {
  const lines = createInterface({input:createReadStream(file),crlfDelay:Infinity});
  let header, footer, count = 0;
  const hash = createHash('sha256');
  for await (const line of lines) {
    const value = JSON.parse(line);
    if (!header) { header = value; continue; }
    if (footer) throw new Error('Unexpected data after the backup footer.');
    if (value.footer === true) footer = value;
    else {
      if (typeof value.key !== 'string' || typeof value.data !== 'string') throw new Error('Invalid backup entry.');
      hash.update(line + '\n'); count++;
    }
  }
  if (header?.format !== 'dcc-netlify-blobs-v1' || header.signature !== signature ||
      footer?.count !== count || footer.checksum !== hash.digest('hex')) throw new Error('The backup is incomplete or for a different Netlify site.');
  const age = Date.now() - Date.parse(header.at);
  if (!Number.isFinite(age) || age < 0 || age > 24 * 3600_000) throw new Error('Create a backup for this site within 24 hours before migrating.');
  const rows = await read('admissions',[]);
  const hashes = new Map();
  for (const row of rows) {
    if (row.exam_id && !row.exam_pass_hash && typeof row.exam_pass === 'string') {
      hashes.set(row.id,{sid:row.exam_id,password:row.exam_pass,hash:await hashPassword(row.exam_pass)});
    }
  }
  if (hashes.size) await change('admissions',[], current => current.map(row => {
    const candidate = hashes.get(row.id);
    if (!candidate || candidate.sid !== row.exam_id || candidate.password !== row.exam_pass || row.exam_pass_hash) return row;
    const { exam_pass, ...keep } = row;
    return {...keep,exam_pass_hash:candidate.hash};
  }));
  console.log(JSON.stringify(await check(),null,2));
}
