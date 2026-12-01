import { createHash, randomBytes } from 'node:crypto';
import { adminPermissions, hashPassword, profile, sign, studentKey, username, verify } from './auth.mjs';
import { meetUrl } from './google.mjs';
import { bad, date, iso, keyPart, noChange, number, string, uid } from './store.mjs';

const text = (input, key, max = 200, required = false) => string(input[key], max, key.replace(/_/g, ' '), required);
const rowKey = (type, id) => `dcc2:${type}:${keyPart(id)}`;
const grantKey = (recording, sid) => rowKey('grant', recording + ':' + studentKey(sid));
const lower = value => String(value ?? '').trim().toLowerCase();
const inScope = (item, a) => {
  const targeted = item.studentIds?.length || item.batch || item.grade;
  if (!targeted) return true;
  return item.studentIds?.some(id => lower(id) === lower(a.exam_id)) ||
    ((item.batch || item.grade) && (!item.batch || lower(item.batch) === lower(a.batch || a.preferred_batch)) &&
    (!item.grade || lower(item.grade) === lower(a.class_grade)));
};

const baseFields = {
  admissions: ['student_name','parent_name','class_grade','school_name','phone','email','course_selected','preferred_batch','notes'],
  enquiries: ['name','phone','email','course_selected','message'],
  demos: ['name','phone','email','class_grade','course_selected','preferred_at']
};
const sectionPerm = {
  admissions: 'admissions', enquiries: 'admissions', demos: 'admissions', people: 'people',
  batches: 'classes', live: 'classes', recordings: 'classes', attendance: 'classes',
  announcements: 'classes', doubts: 'classes', quizzes: 'classes', content: 'content', reports: 'reports', settings: 'settings'
};
const levels = ['class-11', 'class-12', 'jee-main', 'jee-advanced', 'neet-ug'];
const kinds = ['course', 'achievement', 'testimonial'];
const roles = new Set(['student', 'parent']);
const onlyAccount = ({ hash, ...row }) => row;
const safeResult = ({ student_id, ...row }) => row;
const safeLive = ({ meet, studentIds, ...row }) => row;
const safeRecording = ({ fileId, source, ...row }) => row;
const playbackCookie = 'dcc_playback';
const cookieValue = req => (req.headers.get('cookie') || '').split(';').map(x => x.trim())
  .find(x => x.startsWith(playbackCookie + '='))?.slice(playbackCookie.length + 1);
const digestValue = value => createHash('sha256').update(value).digest('hex');

export function platform(db, auth, exams, google, fetcher = fetch) {
  const { read, rows, change, store } = db;
  const all = type => rows(`dcc2:${type}:`);
  const get = (type, id) => read(rowKey(type, id));
  const admissions = () => read('admissions', []);
  const findStudent = (list, id) => list.find(a => a.exam_id && lower(a.exam_id) === lower(id) && !a.archived);

  async function write(type, data, actor, existing) {
    const id = data.id || uid();
    const key = rowKey(type, id);
    const row = await change(key, null, prior => {
      if (existing && !prior) bad('That record does not exist.', 404);
      if (data.updatedAt && prior?.updatedAt !== data.updatedAt) bad('This item was changed. Refresh before editing.', 409);
      return { ...prior, ...data, id, createdAt: prior?.createdAt || iso(), updatedAt: iso() };
    });
    if (actor) await db.audit(actor, type + '.saved', id);
    return row;
  }

  async function migrateInbox() {
    for await (const page of store.list({ prefix: 'inbox:', paginate: true })) {
      for (const item of page.blobs) {
        const row = await read(item.key);
        if (!row?.record || !['admissions', 'enquiries'].includes(row.kind)) continue;
        await change(row.kind, [], old => {
          if (old.some(a => a.inbox_source === item.key)) return noChange;
          const id = old.reduce((max, a) => Math.max(max, Number(a.id) || 0), 0) + 1;
          return [{ ...row.record, id, inbox_source: item.key }, ...old];
        });
        await store.delete(item.key);
      }
    }
  }

  async function form(b, req) {
    const fields = baseFields[b.kind];
    if (!Object.hasOwn(baseFields, b.kind) || !b.record || typeof b.record !== 'object') bad('Invalid form.');
    if (b.record.website) return {};
    await auth.limit('public-form', req, '', 30, 600_000);
    const required = b.kind === 'admissions' ? ['student_name', 'phone', 'class_grade', 'course_selected'] :
      b.kind === 'demos' ? ['name', 'phone', 'class_grade', 'course_selected'] : ['name', 'phone'];
    const value = Object.fromEntries(fields.map(k => [k, text(b.record, k, ['notes','message'].includes(k) ? 1500 : 200, required.includes(k))]));
    if (!/^\+?[\d ()-]{8,22}$/.test(value.phone) || value.phone.replace(/\D/g, '').length < 8) bad('Enter a valid contact number.');
    if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) bad('Enter a valid email address.');
    if (b.kind === 'demos' && value.preferred_at) {
      value.preferred_at = date(value.preferred_at, 'Preferred time');
      if (Date.parse(value.preferred_at) < Date.now()) bad('Choose a preferred time in the future.');
    }
    const digest = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const submitted = iso();
    let receipt;
    const list = await change(b.kind, [], old => {
      const duplicate = old.find(row => row.form_digest === digest && Date.parse(submitted) - Date.parse(row.created_iso) < 86_400_000);
      if (duplicate) { receipt = duplicate.id; return noChange; }
      const id = old.reduce((max, a) => Math.max(max, Number(a.id) || 0), 0) + 1;
      receipt = id;
      return [{ ...value, id, status: 'New', form_digest: digest, created_iso: submitted,
        created_at: new Date(submitted).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) }, ...old];
    });
    return { id: receipt || list[0].id };
  }

  async function updateAdmission(b) {
    const admin = await auth.admin(b.token, 'admissions');
    const id = string(String(b.id ?? ''), 80, 'Application ID', true);
    const raw = b.fields || {};
    const fields = {};
    for (const key of ['status', 'remarks', 'batch', 'exam_id', 'exam_tag']) {
      if (Object.hasOwn(raw, key)) fields[key] = text(raw, key, key === 'remarks' ? 2000 : 100);
    }
    if (fields.status && !['New','Contacted','Pending','Approved','Enrolled','Rejected','Closed'].includes(fields.status)) bad('Invalid application status.');
    if (fields.exam_tag && !['JEE','NEET'].includes(fields.exam_tag)) bad('Invalid exam allocation.');
    if (fields.exam_id && !/^[A-Za-z0-9_.-]{2,80}$/.test(fields.exam_id)) bad('Student IDs use letters, numbers, dots, underscores or hyphens.');
    const password = text(raw, 'password', 240);
    if (password && password.length < 6) bad('Use at least six characters for a student password.');
    const hash = password ? await hashPassword(password) : null;
    const stored = await change('admissions', [], list => {
      const current = list.find(a => String(a.id) === id);
      if (!current) bad('Application not found.', 404);
      if (fields.exam_id === '') bad('Keep the existing Student ID or assign a new one.');
      if (fields.exam_id && current.exam_id && fields.exam_id !== current.exam_id) bad('An existing Student ID is permanent because results and access are linked to it.');
      if (fields.exam_id && list.some(a => a !== current && lower(a.exam_id) === lower(fields.exam_id))) bad('This Student ID is already in use.', 409);
      if (hash && !(fields.exam_id || current.exam_id)) bad('Assign a Student ID before setting its password.');
      const name = 'admission.updated';
      const next = {
        ...current, ...fields,
        history: [...(current.history || []), { at: iso(), by: admin.id, action: name, status: fields.status || current.status }]
      };
      if (hash) {
        delete next.exam_pass;
        next.exam_pass_hash = hash;
        next.auth_version = (current.auth_version || 0) + 1;
      }
      return list.map(a => a === current ? next : a);
    });
    await db.audit(admin.id, 'admission.updated', id);
    return { row: profile(stored.find(a => String(a.id) === id)) };
  }

  async function configureAudience(b, item) {
    const batch = text(item, 'batch', 120);
    const grade = text(item, 'grade', 80);
    const ids = Array.isArray(item.studentIds) ? item.studentIds : [];
    if (ids.length > 200) bad('Select up to 200 students per record.');
    const roster = await admissions();
    const studentIds = [...new Set(ids.map(id => {
      const row = findStudent(roster, string(id, 80));
      if (!row) bad('The selected Student ID was not found.');
      return row.exam_id;
    }))];
    return { batch, grade, studentIds };
  }

  async function settings(b, admin) {
    const action = text(b, 'kind');
    const record = b.record || {};
    const id = username(record.id);
    if (!/^[a-z\d_.-]{2,80}$/.test(id)) bad('Enter a valid account ID.');
    if (action === 'admin' && !admin.owner) bad('Only the primary administrator can manage administrator accounts.', 403);
    const parent = action === 'parent';
    if (!parent && action !== 'admin') bad('Invalid account role.');
    const password = text(record, 'password', 240);
    if (password && password.length < 12) bad('Use a password of at least 12 characters.');
    const hash = password ? await hashPassword(password) : null;
    const studentIds = parent ? (await configureAudience(b, record)).studentIds : [];
    if (parent && !studentIds.length) bad('Link at least one student.');
    const permissions = parent ? [] : adminPermissions.filter(p => record.permissions?.includes(p));
    const key = `account:${action}:${keyPart(id)}`;
    const account = await change(key, null, prior => {
      if (prior?.owner || (!parent && id === username(process.env.ADMIN_USERNAME || 'admin'))) bad('Change the primary administrator password under Settings.');
      if (!prior && !hash) bad('Set an initial password.');
      return {
        ...prior, id, hash: hash || prior.hash, disabled: Boolean(record.disabled), studentIds, permissions,
        version: (prior?.version || 0) + 1
      };
    });
    await db.audit(admin.id, action + '.account.saved', id);
    return { row: onlyAccount(account) };
  }

  async function directory(b) {
    const admin = await auth.admin(b.token, sectionPerm[b.section]);
    if (!Object.hasOwn(sectionPerm, b.section)) bad('Unknown admin section.');
    switch (b.section) {
      case 'admissions':
        await migrateInbox();
        return { rows: (await admissions()).map(profile), batches: await all('batches') };
      case 'enquiries':
      case 'demos':
        await migrateInbox();
        return { rows: await read(b.section, []) };
      case 'people':
        return { rows: (await rows('account:parent:')).map(onlyAccount), students: (await admissions()).filter(a => a.exam_id).map(studentOption) };
      case 'settings':
        return { rows: admin.owner ? (await rows('account:admin:')).map(onlyAccount) : [], audit: (await rows('audit:')).slice(-100).reverse(), owner: admin.owner };
      case 'reports':
        return {
          students: (await admissions()).filter(a => a.exam_id).map(studentOption), results: await exams.results(),
          attendance: await all('attendance'), quizzes: await all('quizResult')
        };
      case 'live':
      case 'announcements':
      case 'attendance':
      case 'quizzes':
        return { rows: await all(b.section), batches: await all('batches'),
          students: (await admissions()).filter(a => a.exam_id && !a.archived).map(studentOption),
          ...(b.section === 'attendance' ? { classes: (await all('live')).map(safeLive) } : {}) };
      case 'recordings':
        return {
          rows: await all('recordings'), classes: await all('live'), google: await google.status(),
          students: (await admissions()).filter(a => a.exam_id && !a.archived).map(studentOption)
        };
      default:
        return { rows: await all(b.section) };
    }
  }

  function studentOption(a) {
    return { sid: a.exam_id, name: a.student_name, grade: a.class_grade, batch: a.batch || a.preferred_batch };
  }

  async function adminSummary(b) {
    const admin = await auth.admin(b.token);
    const can = area => admin.permissions.includes(area);
    const adms = can('admissions') ? await admissions() : [];
    const stats = {};
    if (can('admissions')) Object.assign(stats, {
      admissions: adms.length, students: adms.filter(a => a.exam_id && !a.archived).length,
      pending: adms.filter(a => ['New','Pending','Contacted'].includes(a.status)).length,
      approved: adms.filter(a => ['Approved','Enrolled'].includes(a.status)).length,
      rejected: adms.filter(a => a.status === 'Rejected').length,
      enquiries: (await read('enquiries', [])).length, demos: (await read('demos', [])).length
    });
    if (can('classes')) {
      const attendance = await all('attendance');
      Object.assign(stats, {
        active_batches: (await all('batches')).filter(q => q.active).length,
        upcoming_classes: (await all('live')).filter(q => q.published && !q.cancelled && Date.parse(q.startAt) > Date.now()).length,
        recordings: (await all('recordings')).length, attendance_entries: attendance.length,
        present: attendance.filter(q => q.status === 'Present').length
      });
    }
    if (can('exams')) stats.examinations = Object.keys(await exams.collection()).length;
    const results = can('exams') || can('reports') ? (await exams.results()).sort((a, b) => (b.submitted_iso || b.id).localeCompare(a.submitted_iso || a.id)).slice(0, 5) : [];
    return { id: admin.id, permissions: admin.permissions, stats, results };
  }

  function normalizeContent(item) {
    const contentType = text(item, 'contentType', 25, true);
    if (!kinds.includes(contentType)) bad('Unknown content type.');
    if (contentType === 'course') {
      const slug = text(item, 'slug', 30, true);
      if (!levels.includes(slug)) bad('Choose an existing course.');
      return {
        contentType, slug, title: text(item, 'title', 110, true), body: text(item, 'body', 1600, true),
        audience: text(item, 'audience', 800), syllabus: text(item, 'syllabus', 1800),
        approach: text(item, 'approach', 1200), batch: text(item, 'batch', 600),
        pattern: text(item, 'pattern', 900), duration: text(item, 'duration', 150), faq: text(item, 'faq', 1500),
        published: Boolean(item.published)
      };
    }
    const person = text(item, 'person', 100);
    if (person && !item.consent) bad('Confirm permission before including a student name.');
    return {
      contentType, title: text(item, 'title', 110, true), body: text(item, 'body', 1300, true),
      person, category: text(item, 'category', 120), year: text(item, 'year', 12),
      published: Boolean(item.published), consent: Boolean(item.consent)
    };
  }

  function questions(input) {
    if (!Array.isArray(input) || !input.length || input.length > 100) bad('Include 1 to 100 quiz questions.');
    return input.map(q => {
      if (!q || !Array.isArray(q.options) || q.options.length !== 4) bad('Each question needs four options.');
      return {
        text: text(q, 'text', 1200, true), options: q.options.map(x => string(x, 350, 'Option', true)),
        answer: number(q.answer, 0, 3, 'Answer index'), topic: text(q, 'topic', 120),
        difficulty: text(q, 'difficulty', 50)
      };
    });
  }

  async function adminWrite(b) {
    const { section } = b;
    if (!Object.hasOwn(sectionPerm, section)) bad('Unknown admin section.');
    const admin = await auth.admin(b.token, sectionPerm[section]);
    const item = b.record || {};
    const id = item.id ? string(item.id, 100) : '';
    let fields;
    switch (section) {
      case 'enquiries':
      case 'demos': {
        const status = text(item, 'status', 20, true);
        if (!['New','Contacted','Closed'].includes(status)) bad('Invalid enquiry status.');
        const list = await change(section, [], old => old.map(row => String(row.id) === String(item.id)
          ? { ...row, status, remarks: text(item, 'remarks', 1500) }
          : row));
        await db.audit(admin.id, section + '.updated', item.id);
        return { row: list.find(row => String(row.id) === String(item.id)) };
      }
      case 'people': return settings({ ...b, kind: 'parent' }, admin);
      case 'settings': return settings({ ...b, kind: 'admin' }, admin);
      case 'batches':
        fields = { title: text(item, 'title', 120, true), grade: text(item, 'grade', 80), schedule: text(item, 'schedule', 240), active: Boolean(item.active) };
        break;
      case 'live':
        fields = {
          title: text(item, 'title', 150, true), teacher: text(item, 'teacher', 120, true),
          topic: text(item, 'topic', 150), description: text(item, 'description', 2000),
          startAt: date(item.startAt, 'Starting time'), endAt: date(item.endAt, 'Ending time'),
          meet: meetUrl(item.meet), published: Boolean(item.published), cancelled: Boolean(item.cancelled),
          ...await configureAudience(b, item)
        };
        if (fields.endAt <= fields.startAt) bad('Ending time must follow the starting time.');
        break;
      case 'attendance': {
        const student = findStudent(await admissions(), item.sid);
        if (!student) bad('Select an existing student.');
        const day = date(item.day).slice(0, 10);
        const status = text(item, 'status', 20, true);
        if (!['Present','Absent','Excused'].includes(status)) bad('Invalid attendance status.');
        const classId = text(item, 'classId', 100);
        const live = classId ? await get('live', classId) : null;
        if (classId && !live) bad('Select an existing class.');
        return { row: await write(section, {
          id: createHash('sha256').update([student.exam_id, day, classId].join('|')).digest('hex'),
          sid: student.exam_id, day, classId, status, topic: live?.topic || text(item, 'topic', 120)
        }, admin.id) };
      }
      case 'announcements':
        fields = { title: text(item, 'title', 150, true), body: text(item, 'body', 2400, true), published: Boolean(item.published), ...await configureAudience(b, item) };
        break;
      case 'content':
        fields = normalizeContent(item);
        if (fields.contentType === 'course') return { row: await write(section, { ...fields, id: fields.slug, updatedAt: item.updatedAt }, admin.id) };
        break;
      case 'doubts':
        if (!id) bad('Select an existing message.');
        fields = { reply: text(item, 'reply', 2400, true), repliedAt: iso() };
        break;
      case 'quizzes':
        fields = {
          title: text(item, 'title', 140, true), description: text(item, 'description', 1200),
          startAt: date(item.startAt, 'Opening time'), endAt: date(item.endAt, 'Closing time'),
          minutes: number(item.minutes, 1, 180, 'Quiz duration'),
          published: Boolean(item.published), questions: questions(item.questions), ...await configureAudience(b, item)
        };
        if (fields.endAt <= fields.startAt) bad('Closing time must follow opening time.');
        if (id) {
          const previous = await get(section, id);
          if (previous?.published && Date.now() >= Date.parse(previous.startAt)) bad('A published quiz cannot be edited after its opening time.');
        }
        break;
      default: bad('This section uses a dedicated action.');
    }
    return { row: await write(section, { ...fields, id, updatedAt: item.updatedAt }, admin.id, Boolean(id)) };
  }

  async function adminRemove(b) {
    if (!['content','announcements','batches'].includes(b.section)) bad('This record cannot be removed here.');
    const admin = await auth.admin(b.token, sectionPerm[b.section]);
    const id = text(b, 'id', 100, true);
    await store.delete(rowKey(b.section, id));
    await db.audit(admin.id, b.section + '.removed', id);
    return {};
  }

  async function visibleContent() {
    return (await all('content')).filter(item => item.published).map(({ consent, ...item }) => item);
  }

  async function dashboard(b) {
    const session = verify(b.token);
    if (!roles.has(session?.role)) bad('Sign in first.', 401);
    const parent = session.role === 'parent' ? await auth.parent(b.token) : null;
    const list = parent ? (await admissions()).filter(a => a.exam_id && parent.studentIds.includes(a.exam_id) && !a.archived) : [await auth.student(b.token)];
    const a = b.sid ? list.find(row => row.exam_id === b.sid) : list[0];
    if (!a) bad('No linked student is available.', 403);
    const [scheduled, attendance, upcoming, announcements, quizList, quizResults, doubts, resultRows, batches] = await Promise.all([
      all('live'), all('attendance'), exams.examsFor(a), all('announcements'), all('quizzes'),
      all('quizResult'), parent ? [] : all('doubts'), exams.results(), all('batches')
    ]);
    const live = scheduled.filter(item => item.published && !item.cancelled && Date.parse(item.endAt) > Date.now() && inScope(item, a))
      .sort((x, y) => x.startAt.localeCompare(y.startAt)).map(safeLive);
    const studentAttendance = attendance.filter(item => item.sid === a.exam_id).sort((x, y) => y.day.localeCompare(x.day));
    const studentResults = resultRows.filter(r => r.student_id === a.exam_id).sort((x, y) => (y.submitted_iso || y.id).localeCompare(x.submitted_iso || x.id)).map(safeResult);
    const publicProfile = Object.fromEntries(['id','exam_id','student_name','class_grade','school_name','parent_name','phone','email','course_selected','preferred_batch','batch','status','created_at'].map(k => [k, a[k]]));
    const grants = parent ? [] : (await all('grant')).filter(g => g.sid === a.exam_id && g.active);
    const recordings = (await Promise.all(grants.map(async grant => {
      const row = await get('recordings', grant.recordingId);
      const liveClass = row && scheduled.find(item => item.id === row.classId);
      if (!row || row.archived || !liveClass || Date.parse(liveClass.endAt) > Date.now()) return null;
      return {
        ...safeRecording(row), expiry: grant.expiry, remaining: grant.limit == null ? null : Math.max(0, grant.limit - grant.used),
        expired: Boolean(grant.expiry && Date.parse(grant.expiry) <= Date.now())
      };
    }))).filter(Boolean);
    const quizzes = parent ? [] : quizList.filter(q => q.published && inScope(q, a)).map(q => ({
      id: q.id, title: q.title, description: q.description, startAt: q.startAt,
      endAt: q.endAt, minutes: q.minutes, count: q.questions.length,
      result: quizResults.find(r => r.quizId === q.id && r.sid === a.exam_id)
    }));
    return {
      role: session.role, profile: publicProfile, linked: list.map(studentOption), live, attendance: studentAttendance,
      results: studentResults, upcoming, announcements: announcements.filter(n => n.published && inScope(n, a)).map(({ studentIds, ...row }) => row).reverse(),
      batch: batches.find(q => q.title === (a.batch || a.preferred_batch)),
      recordings, quizzes, doubts: doubts.filter(q => q.sid === a.exam_id),
      aiEnabled: !parent && Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL)
    };
  }

  async function join(b) {
    const a = await auth.student(b.token);
    const row = await get('live', text(b, 'id', 100, true));
    if (!row || row.cancelled || !row.published || !inScope(row, a)) bad('This class is unavailable.', 404);
    if (Date.now() < Date.parse(row.startAt) || Date.now() >= Date.parse(row.endAt)) bad('The join link is available during the scheduled class.', 403);
    return { url: row.meet };
  }

  async function saveRecording(b) {
    const admin = await auth.admin(b.token, 'classes');
    const item = b.record || {};
    const id = text(item, 'id', 100);
    const current = id ? await get('recordings', id) : null;
    if (id && !current) bad('Recording not found.', 404);
    const classId = text(item, 'classId', 100, true);
    const live = await get('live', classId);
    if (!live) bad('Choose an existing class.');
    const media = current || await google.file(item.fileId);
    const key = id || createHash('sha256').update(classId + '|' + media.fileId).digest('hex');
    return { row: await write('recordings', {
      id: key, classId, fileId: media.fileId, mimeType: media.mimeType, size: media.size,
      title: text(item, 'title', 170) || media.title || live.title, topic: text(item, 'topic', 120) || live.topic,
      batch: live.batch, classDate: live.startAt, recordedAt: media.recordedAt || media.createdAt,
      duration: media.duration, archived: Boolean(item.archived), updatedAt: item.updatedAt
    }, admin.id, Boolean(id)) };
  }

  async function syncClass(live, actor) {
    const found = await google.recordings(live);
    const warnings = [];
    let count = 0;
    for (const entry of found) {
      try {
        const media = await google.file(entry.driveDestination.file);
        const id = createHash('sha256').update(live.id + '|' + media.fileId).digest('hex');
        if (await get('recordings', id)) continue;
        const { title, createdAt, ...metadata } = media;
        await store.setJSON(rowKey('recordings', id), {
          ...metadata, id, classId: live.id, title: title || live.title, topic: live.topic, batch: live.batch,
          classDate: live.startAt, recordedAt: entry.startTime || createdAt, createdAt: iso(), updatedAt: iso(),
          duration: media.duration || Math.max(0, Math.round((Date.parse(entry.endTime) - Date.parse(entry.startTime)) / 1000)),
          source: entry.name, archived: false
        }, { onlyIfNew: true }).then(result => { if (result.modified) count++; });
      } catch (error) {
        warnings.push(error.status ? error.message : 'Could not import a Google recording.');
      }
    }
    if (count) await db.audit(actor, 'recording.synced', live.id);
    return { count, found: found.length, warnings };
  }

  async function syncRecordings(b) {
    const admin = await auth.admin(b.token, 'classes');
    const live = await get('live', text(b, 'id', 100, true));
    if (!live) bad('Class not found.', 404);
    return syncClass(live, admin.id);
  }

  async function driveSettings(b) {
    const admin = await auth.admin(b.token, 'classes');
    const live = await get('live', text(b, 'id', 100, true));
    if (!live) bad('Class not found.', 404);
    const result = await google.recordingSettings(b, live);
    if (b.enable) await db.audit(admin.id, 'meet.recording.configured', live.id);
    return result;
  }

  async function grants(b) {
    await auth.admin(b.token, 'classes');
    const recordingId = text(b, 'id', 100, true);
    const row = await get('recordings', recordingId);
    if (!row) bad('Recording not found.', 404);
    const records = (await all('grant')).filter(g => g.recordingId === row.id);
    return { rows: records.map(({ sessions, ...g }) => ({ ...g, sessions: Object.values(sessions || {}).filter(s => s.startedAt) })) };
  }

  async function grant(b) {
    const admin = await auth.admin(b.token, 'classes');
    const id = text(b, 'id', 100, true);
    const recording = await get('recordings', id);
    if (!recording || recording.archived) bad('Recording not found.', 404);
    const selected = (await configureAudience(b, b)).studentIds;
    if (!selected.length) bad('Select one or more students.');
    const active = b.active === true;
    const limit = active && b.limit !== null && b.limit !== '' && b.limit !== undefined ? number(b.limit, 1, 100, 'View limit') : null;
    const expiry = active && b.expiry ? date(b.expiry, 'Access expiry') : null;
    if (expiry && Date.parse(expiry) <= Date.now()) bad('Access expiry must be in the future.');
    for (const sid of selected) {
      await change(grantKey(id, sid), null, old => ({
        sid, recordingId: id, active, limit, expiry, used: old?.used || 0, sessions: old?.sessions || {},
        version: (old?.version || 0) + 1, updatedAt: iso()
      }));
      await db.audit(admin.id, active ? 'recording.granted' : 'recording.revoked', id + ':' + sid);
    }
    return {};
  }

  function assertGrant(g) {
    if (!g?.active || (g.expiry && Date.parse(g.expiry) <= Date.now())) bad('Recording access expired or was revoked.', 403);
  }

  async function prepare(b, req) {
    const payload = verify(b.token);
    const id = text(b, 'id', 100, true);
    const row = await get('recordings', id);
    if (!row || row.archived) bad('This recording is unavailable.', 404);
    const duration = Math.min(6 * 3600_000, Math.max(3 * 3600_000, (row.duration || 0) * 1000 + 900_000));
    const existing = cookieValue(req);
    const proof = /^[A-Za-z0-9_-]{43}$/.test(existing || '') ? existing : randomBytes(32).toString('base64url');
    const browser = digestValue(proof);
    let token;
    if (payload?.role === 'admin') {
      const admin = await auth.admin(b.token, 'classes');
      token = sign({ role: 'video-admin', id, owner: admin.id, version: admin.version, browser }, duration);
    } else {
      const a = await auth.student(b.token);
      const live = await get('live', row.classId);
      if (!live || Date.parse(live.endAt) > Date.now()) bad('This recording becomes available after the scheduled class.', 403);
      const key = grantKey(id, a.exam_id);
      const now = Date.now();
      const ticket = uid();
      let chosen;
      const g = await change(key, null, old => {
        assertGrant(old);
        const prior = Object.values(old.sessions || {}).find(s => s.expires > now && s.version === old.version &&
          (s.startedAt ? now - Date.parse(s.startedAt) < Math.max(30 * 60_000, (row.duration || 0) * 1000 + 15 * 60_000) : s.availableUntil > now));
        chosen = prior?.id || ticket;
        if (prior) return noChange;
        if (old.limit != null && old.used >= old.limit) bad('You have used all permitted views.', 403);
        return {
          ...old, sessions: { ...old.sessions, [ticket]: { id: ticket, version: old.version, expires: now + duration, startedAt: null, availableUntil: now + 600_000 } }
        };
      });
      const selected = g.sessions[chosen];
      token = sign({ role: 'video', id, sid: a.exam_id, ticket: chosen, version: g.version, browser, authVersion: a.auth_version || 0 }, selected.expires - now);
    }
    return new Response(JSON.stringify({ url: '/.netlify/functions/api?video=' + encodeURIComponent(token) }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store',
        'set-cookie': `${playbackCookie}=${proof}; Path=/.netlify/functions/api; HttpOnly; Secure; SameSite=Strict; Max-Age=21600` }
    });
  }

  async function stream(req, token) {
    const p = verify(token);
    const proof = cookieValue(req);
    if (!['video','video-admin'].includes(p?.role) || !proof || digestValue(proof) !== p.browser) bad('Playback authorization expired.', 401);
    const row = await get('recordings', p.id);
    if (!row || row.archived) bad('Recording unavailable.', 404);
    const key = p.role === 'video' ? grantKey(p.id, p.sid) : null;
    if (p.role === 'video-admin') {
      await auth.admin(sign({ role: 'admin', id: p.owner, version: p.version }, 5000), 'classes');
    } else {
      await auth.student(sign({ role: 'student', sid: p.sid, version: p.authVersion }, 5000));
      const g = await read(key);
      assertGrant(g);
      if (g.version !== p.version || !g.sessions?.[p.ticket]) bad('Open a fresh playback session.', 403);
    }
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') || 'bytes=0-');
    if (!match) bad('Unsupported range.', 416);
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : Infinity, start + 2 * 1024 ** 2 - 1);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) bad('Invalid range.', 416);
    const upstream = await google.media(row.fileId, `bytes=${start}-${end}`);
    if (key && upstream.status === 206) {
      try {
        await change(key, null, g => {
          assertGrant(g);
          const session = g.sessions?.[p.ticket];
          if (g.version !== p.version || !session || session.expires <= Date.now()) bad('Open a fresh playback session.', 403);
          if (session.startedAt) return noChange;
          if (session.availableUntil <= Date.now() || (g.limit != null && g.used >= g.limit)) bad('Playback is no longer available.', 403);
          return {
            ...g, used: g.used + 1,
            sessions: { ...g.sessions, [p.ticket]: { ...session, startedAt: iso() } }
          };
        });
      } catch (error) {
        await upstream.body?.cancel();
        throw error;
      }
    }
    const headers = new Headers({
      'content-type': row.mimeType, 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin'
    });
    for (const field of ['content-range','content-length']) {
      const value = upstream.headers.get(field);
      if (value) headers.set(field, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  async function quiz(b, intent, student) {
    const a = student || await auth.student(b.token);
    const quizId = text(b, 'id', 100, true);
    const q = await get('quizzes', quizId);
    if (!q?.published || (!student && !inScope(q, a))) bad('Quiz is unavailable.', 404);
    const now = Date.now();
    const opens = Date.parse(q.startAt), closes = Date.parse(q.endAt);
    const keyId = quizId + ':' + studentKey(a.exam_id);
    const key = rowKey('quizAttempt', keyId);
    const answerMap = value => Object.fromEntries(Object.entries(value || {}).filter(([k, v]) => /^\d+$/.test(k) && +k < q.questions.length && [0,1,2,3].includes(v)));
    if (intent === 'leaderboard') {
      if (now < closes) bad('The leaderboard opens after the quiz closes.', 403);
      const participants = (await all('quizResult')).filter(r => r.quizId === quizId);
      participants.sort((x, y) => y.correct - x.correct || x.usedSeconds - y.usedSeconds || x.at.localeCompare(y.at));
      return { rows: participants.map((r, i) => ({ rank: i + 1, name: r.sid === a.exam_id ? 'You' : 'Student ' + (i + 1), score: r.correct, total: r.total, seconds: r.usedSeconds })) };
    }
    if (now < opens) bad('This quiz has not opened yet.', 403);
    const result = await change(key, null, old => {
      if (old?.result) return noChange;
      if (!old) {
        if (intent !== 'start' || now >= closes) bad('The quiz is closed or has not started.', 409);
        return { at: now, end: Math.min(closes, now + q.minutes * 60_000), answers: {}, revision: 0, quizId, sid: a.exam_id };
      }
      if (now >= old.end || intent === 'submit') {
        const answers = now < old.end && (Number(b.revision) || 0) >= old.revision ? answerMap(b.answers) : old.answers;
        const breakdown = q.questions.map((question, i) => ({
          topic: question.topic, difficulty: question.difficulty,
          outcome: answers[i] == null ? 'blank' : answers[i] === question.answer ? 'correct' : 'wrong'
        }));
        return { ...old, result: {
          quizId, sid: a.exam_id, title: q.title, total: q.questions.length,
          correct: breakdown.filter(row => row.outcome === 'correct').length,
          wrong: breakdown.filter(row => row.outcome === 'wrong').length,
          blank: breakdown.filter(row => row.outcome === 'blank').length,
          breakdown, at: iso(), usedSeconds: Math.round((Math.min(now, old.end) - old.at) / 1000)
        } };
      }
      if (intent === 'save') {
        const revision = number(b.revision, 0, now + 600_000, 'Answer revision');
        if (revision >= old.revision) return { ...old, answers: answerMap(b.answers), revision };
      }
      return noChange;
    });
    if (result.result) {
      await store.setJSON(rowKey('quizResult', keyId), result.result, { onlyIfNew: true });
      return { result: result.result };
    }
    return {
      end: result.end, remaining: result.end - now, answers: result.answers, revision: result.revision,
      ...(intent === 'start' ? { questions: q.questions.map(({ answer, ...fields }) => fields) } : {})
    };
  }

  async function doubt(b) {
    const a = await auth.student(b.token);
    return { row: await write('doubts', {
      sid: a.exam_id, name: a.student_name,
      title: text(b, 'title', 140, true), body: text(b, 'body', 2200, true)
    }) };
  }

  async function assistant(b, req) {
    const a = await auth.student(b.token);
    if (!(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL)) bad('Ask your teacher to enable the chemistry assistant.', 503);
    const question = text(b, 'question', 3000, true);
    await auth.limit('ai', req, a.exam_id, 10, 3600_000);
    const response = await fetcher('https://api.openai.com/v1/responses', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL, store: false, max_output_tokens: 1400,
        instructions: 'Help Indian Class 11 and 12, JEE and NEET chemistry students learn. Explain in steps and check units. Offer normal academic examples, practice questions and corrections. Decline requests for harmful chemical synthesis, weapons, poisons or unsafe experiments, and provide safe conceptual alternatives. Do not request personal information or claim certainty where uncertain.',
        input: question
      }),
      signal: AbortSignal.timeout(24000)
    });
    if (!response.ok) bad('The chemistry assistant is temporarily unavailable.', 502);
    const result = await response.json();
    const output = (result.output || []).flatMap(x => x.content || []).map(x => x.text || x.refusal).filter(Boolean).join('\n');
    if (!output) bad('The assistant did not return a response. Try a shorter question.', 502);
    return { answer: output };
  }

  async function scheduled() {
    await exams.maintenance();
    for (const attempt of await all('quizAttempt')) {
      if (attempt.result || attempt.end > Date.now()) continue;
      try { await quiz({ id: attempt.quizId }, 'expire', { exam_id: attempt.sid }); }
      catch (error) { console.error('DCC quiz finalization failed', error.status || error.name); }
    }
    if (process.env.GOOGLE_AUTO_SYNC !== 'true' || !(await google.status()).connected) return;
    const end = Date.now() - 7 * 86_400_000;
    const classes = (await all('live')).filter(q => q.published && !q.cancelled && Date.parse(q.endAt) > end && Date.parse(q.endAt) < Date.now());
    const last = await read('integration:sync-cursor', {});
    const ordered = classes.sort((a, b) => a.id.localeCompare(b.id));
    const next = ordered.filter(item => item.id > (last.id || ''));
    for (const live of [...next, ...ordered.filter(item => item.id <= (last.id || ''))].slice(0, 2)) {
      try { await syncClass(live, 'scheduled'); } catch (error) { console.error('DCC recording sync failed', live.id, error.status || error.name); }
      await store.setJSON('integration:sync-cursor', { id: live.id });
    }
  }

  return {
    stream, scheduled,
    actions: {
      form, adminSummary, adminDirectory: directory, adminWrite, adminRemove, updateAdmission,
      dashboard, joinClass: join, saveRecording, syncRecordings, driveSettings, recordingGrants: grants,
      recordingGrant: grant, recordingPrepare: prepare, quizStart: b => quiz(b, 'start'), quizSave: b => quiz(b, 'save'),
      quizSubmit: b => quiz(b, 'submit'), quizLeaderboard: b => quiz(b, 'leaderboard'), doubt, assistant,
      async portalStudentLogin(b, req) { const result = await auth.loginStudent(b, req); return { token: result.token }; },
      async adminGet(b) {
        const a = await auth.admin(b.token, 'admissions');
        if (!a.permissions.includes('exams')) bad('This legacy console requires admissions and exam permissions.', 403);
        await migrateInbox();
        return { admissions: (await admissions()).map(profile), enquiries: await read('enquiries', []), ...await exams.actions.examAdminData(b) };
      },
      async publicInfo() { return { results: await exams.publicResults(), content: await visibleContent() }; },
      async publicContent() { return { rows: await visibleContent() }; }
    }
  };
}
