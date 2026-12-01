import { bad, iso, keyPart, noChange, number, string, uid } from './store.mjs';

const GRACE = 5000;
const tags = new Set(['JEE', 'NEET']);
const paperKey = id => 'pdf:' + id;
const sessionKey = sid => 'sess:' + keyPart(sid);
const resultKey = (id, sid) => `res:${id}:${keyPart(sid)}`;
const round = value => +value.toFixed(2);
const warning = 'Stay in the exam window. Leaving fullscreen or switching away is recorded.';
const eventTypes = new Set(['hidden', 'blur', 'fullscreen-exit', 'navigate', 'print', 'copy']);

function policy(source = {}) {
  return {
    fullscreen: source.fullscreen !== false,
    action: source.action === 'submit' ? 'submit' : 'warn',
    threshold: Number.isInteger(source.threshold) && source.threshold > 0 ? source.threshold : 3,
    warning: source.warning || warning
  };
}

function meta(ex) {
  return {
    examId: ex.id, tag: ex.tag, title: ex.title, duration: ex.duration,
    correct: ex.correct, negative: ex.negative, n: ex.key.length,
    pages: ex.pdfPages, policy: policy(ex.policy)
  };
}

function answers(input, length) {
  return Object.fromEntries(Object.entries(input || {}).filter(([index, value]) => {
    const n = Number(index);
    return Number.isInteger(n) && String(n) === index && n >= 0 && n < length && [0, 1, 2, 3].includes(value);
  }));
}

function calculate(ex, sess, auto) {
  let correct = 0, wrong = 0, blank = 0;
  const topics = {}, difficulty = {};
  ex.key.forEach((key, index) => {
    const answer = sess.ans?.[index];
    const outcome = answer === undefined ? 'blank' : 'ABCD'[answer] === key ? 'correct' : 'wrong';
    if (outcome === 'correct') correct++;
    if (outcome === 'wrong') wrong++;
    if (outcome === 'blank') blank++;
    const entry = ex.questionMeta?.[index] || {};
    for (const [group, field] of [[topics, entry.topic], [difficulty, entry.difficulty]]) {
      if (!field) continue;
      if (!Object.hasOwn(group, field)) Object.defineProperty(group, field, { value: { correct: 0, wrong: 0, blank: 0 }, enumerable: true });
      group[field][outcome]++;
    }
  });
  const total = round(ex.key.length * sess.m);
  const score = round(correct * sess.m - wrong * sess.ng);
  return {
    id: 'R-' + sess.start + '-' + keyPart(sess.sid), exam_id: ex.id, tag: ex.tag, title: ex.title,
    student_id: sess.sid, name: sess.name, class_grade: sess.cls,
    score, total, gained: round(correct * sess.m), lost: round(wrong * sess.ng), correct, wrong, blank,
    accuracy: correct + wrong ? round(100 * correct / (correct + wrong)) : 0,
    percent: total ? round(100 * score / total) : 0, topics, difficulty,
    time_taken: Math.round((Math.min(Date.now(), sess.end) - sess.start) / 1000),
    submitted_at: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    submitted_iso: iso(), auto: Boolean(auto)
  };
}

function normalizeExam(source, tag) {
  const ex = { ...source };
  if (!source || !tags.has(tag) || !/^[A-Za-z0-9_-]{1,80}$/.test(ex.id)) bad('Invalid exam.');
  ex.tag = tag;
  ex.title = string(ex.title, 170, 'Exam title', true);
  ex.duration = number(ex.duration, 1, 600, 'Duration');
  ex.correct = number(ex.correct, 0.01, 1000, 'Marks per correct answer', false);
  ex.negative = number(ex.negative, 0, 1000, 'Negative marks', false);
  if (!Array.isArray(ex.key) || ex.key.length > 300 || ex.key.some(k => k !== null && !['A','B','C','D'].includes(k))) bad('Invalid answer key.');
  ex.questionMeta = ex.key.map((_, index) => {
    const entry = ex.questionMeta?.[index] || {};
    return { topic: string(entry.topic, 100), difficulty: string(entry.difficulty, 30) };
  });
  ex.active = Boolean(ex.active);
  ex.showResults = Boolean(ex.showResults);
  ex.policy = policy({
    fullscreen: ex.policy?.fullscreen,
    action: ex.policy?.action,
    threshold: number(ex.policy?.threshold ?? 3, 1, 30, 'Violation threshold'),
    warning: string(ex.policy?.warning, 300)
  });
  return ex;
}

export function examination(db, auth) {
  const { store, read, change, rows } = db;
  const collection = () => read('exams', {});
  const results = () => rows('res:');
  const archiveKey = id => 'exam-archive:' + id;
  const forSession = async (sess, current) => sess && (sess.snapshot || (sess.examId === current?.id ? current : await read(archiveKey(sess.examId))));

  async function finish(sess, ex, auto, input, revision = 0) {
    const saved = await change(sessionKey(sess.sid), null, current => {
      if (!current || current.start !== sess.start) bad('No active exam attempt.', 409);
      if (current.result) return noChange;
      const snapshot = current.snapshot || ex;
      if (!snapshot) bad('The exam configuration is unavailable.', 409);
      const fresh = Date.now() <= current.end + GRACE && input && revision >= (current.revision || 0);
      const next = { ...current, ans: fresh ? answers(input, snapshot.key.length) : current.ans };
      return { ...next, result: calculate(snapshot, next, auto) };
    });
    const key = resultKey(saved.examId, saved.sid);
    await store.setJSON(key, saved.result, { onlyIfNew: true });
    return read(key, saved.result);
  }

  async function reconcile(sess, ex) {
    if (sess?.result || (sess && Date.now() > sess.end + GRACE && (sess.snapshot || ex))) {
      return finish(sess, ex, true);
    }
    return null;
  }

  async function finalizeAll(exams) {
    const sessions = await rows('sess:');
    for (const sess of sessions) {
      if (!sess.result && Date.now() <= sess.end + GRACE) continue;
      const ex = await forSession(sess, Object.values(exams).find(paper => paper.id === sess.examId));
      if (!await read(resultKey(sess.examId, sess.sid))) {
        try { await reconcile(sess, ex); } catch (error) {
          if (error.status !== 409) throw error;
        }
      }
    }
  }

  async function lookup(sid, ex) {
    const session = await read(sessionKey(sid));
    return session?.examId === ex?.id ? session : null;
  }

  function active(ex) {
    return !!ex?.active && ex.hasPdf && ex.key?.length && ex.key.every(Boolean);
  }

  function resume(sess) {
    return {
      attempt: sess.start, remaining: Math.max(0, sess.end - Date.now()),
      ans: sess.ans || {}, revision: sess.revision || 0, marks: sess.marks || []
    };
  }

  const actions = {
    async examAdminData(b) {
      await auth.admin(b.token, 'exams');
      const exams = await collection();
      await finalizeAll(exams);
      const archive = (await rows('exam-archive:')).map(({ id, tag, title, hasPdf, pdfName, archivedAt }) => ({ id, tag, title, hasPdf, pdfName, archivedAt }));
      return { exams, archive, results: await results() };
    },
    async examSave(b) {
      const admin = await auth.admin(b.token, 'exams');
      const tag = string(b.tag, 10);
      const ex = normalizeExam(b.exam, tag);
      const before = string(b.expectedId, 80);
      const expectedRevision = Number(b.expectedRevision) || 0;
      const original = (await collection())[tag];
      if (original?.id === before && before !== ex.id && (original.revision || 0) === expectedRevision) {
        await store.setJSON(archiveKey(original.id), { ...original, archivedAt: iso() }, { onlyIfNew: true });
      }
      if (ex.active && (!ex.key.length || ex.key.includes(null) || !ex.hasPdf || !await store.getMetadata(paperKey(ex.pdfBlob || ex.id)))) {
        bad('Upload a question paper and complete the answer key before opening this exam.');
      }
      const saved = await change('exams', {}, old => {
        const current = old[tag];
        if ((current?.id || '') !== before || (current?.revision || 0) !== expectedRevision) {
          bad('This paper was edited on another device. Refresh before saving again.', 409);
        }
        return { ...old, [tag]: { ...ex, revision: expectedRevision + 1 } };
      });
      await db.audit(admin.id, 'exam.saved', ex.id);
      return { exam: saved[tag] };
    },
    async adminPutPdf(b) {
      const admin = await auth.admin(b.token, 'exams');
      const id = string(b.id, 80, 'Exam ID', true);
      if (!/^[A-Za-z0-9_-]+$/.test(id)) bad('Invalid exam ID.');
      const encoded = b.b64;
      if (typeof encoded !== 'string' || encoded.length > 5_600_000 || encoded.length < 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) bad('Choose a PDF under 4 MB.');
      const pdf = Buffer.from(encoded, 'base64');
      if (pdf.length > 4 * 1024 ** 2 || pdf.subarray(0, 5).toString() !== '%PDF-') bad('The uploaded file must be a valid PDF.');
      const blob = id + '-' + uid();
      await store.set(paperKey(blob), encoded);
      await db.audit(admin.id, 'exam.pdf.uploaded', id);
      return { blob };
    },
    async adminGetPdf(b) {
      await auth.admin(b.token, 'exams');
      const id = string(b.id, 80, 'Exam ID', true);
      const ex = Object.values(await collection()).find(p => p.id === id) || await read(archiveKey(id));
      if (!ex?.hasPdf) bad('No question paper was uploaded for this exam.', 404);
      const b64 = await store.get(paperKey(ex.pdfBlob || ex.id));
      if (!b64) bad('The question paper is missing from storage.', 404);
      return { b64, name: ex.pdfName || 'question-paper.pdf' };
    },
    async adminDelResults(b) {
      const admin = await auth.admin(b.token, 'exams');
      const id = string(b.examId, 80, 'Exam ID', true);
      const sid = string(b.sid, 80, 'Student ID');
      const all = sid ? [await read(sessionKey(sid))] : await rows('sess:');
      for (const session of all) {
        if (session?.examId === id) {
          if (!session.result && Date.now() <= session.end + GRACE) bad('Wait for active attempts to end before resetting results.', 409);
          await store.delete(sessionKey(session.sid));
        }
      }
      if (sid) await store.delete(resultKey(id, sid));
      else {
        for await (const page of store.list({ prefix: `res:${id}:`, paginate: true })) {
          await Promise.all(page.blobs.map(blob => store.delete(blob.key)));
        }
      }
      await db.audit(admin.id, 'exam.results.reset', id);
      return {};
    },
    async examViolations(b) {
      await auth.admin(b.token, 'exams');
      return { events: (await rows('exam-event:')).filter(e => !b.examId || e.examId === b.examId).sort((a, b) => b.at.localeCompare(a.at)) };
    },
    async studentLogin(b, req) {
      const { row, token } = await auth.loginStudent(b, req);
      const student = { student_name: row.student_name, class_grade: row.class_grade, exam_id: row.exam_id };
      const ex = (await collection())[row.exam_tag];
      const previous = await read(sessionKey(row.exam_id));
      if (previous && !previous.result && previous.examId !== ex?.id) {
        const priorExam = await forSession(previous, ex);
        if (priorExam && !await reconcile(previous, priorExam) && Date.now() <= previous.end + GRACE) {
          return { status: 'resume', token, student, meta: meta(priorExam), ...resume(previous) };
        }
      }
      if (!ex) return { status: 'notag', student, token };
      const sess = await lookup(row.exam_id, ex);
      const done = await read(resultKey(ex.id, row.exam_id)) || await reconcile(sess, ex);
      if (done) return { status: 'done', student, token, result: done, title: ex.title };
      if (sess) return { status: 'resume', token, student, meta: meta(sess.snapshot || ex), ...resume(sess) };
      if (!active(ex)) return { status: 'closed', student, token };
      return { status: 'ready', token, student, meta: meta(ex) };
    },
    async studentStart(b) {
      const row = await auth.student(b.token);
      const ex = (await collection())[row.exam_tag];
      if (!active(ex)) bad('There is no exam open right now.');
      if (await read(resultKey(ex.id, row.exam_id))) bad('You have already submitted this exam.', 409);
      if (b.snap && b.snap !== [ex.correct, ex.negative, ex.duration, ex.key.length].join('|')) return { changed: true, meta: meta(ex) };
      const now = Date.now();
      const sess = await change(sessionKey(row.exam_id), null, old => {
        if (old?.examId === ex.id) return noChange;
        if (old && !old.result && now <= old.end + GRACE) bad('Finish the existing exam attempt first.', 409);
        return {
          examId: ex.id, sid: row.exam_id, name: row.student_name, cls: row.class_grade,
          start: now, end: now + ex.duration * 60_000, m: ex.correct, ng: ex.negative,
          ans: {}, marks: [], snapshot: ex
        };
      });
      if (await reconcile(sess, ex)) bad('You have already submitted this exam.', 409);
      return resume(sess);
    },
    async studentSave(b) {
      const row = await auth.student(b.token);
      const key = sessionKey(row.exam_id);
      const ex = (await collection())[row.exam_tag];
      const next = await change(key, null, async sess => {
        if (!sess || (b.attempt && b.attempt !== sess.start)) bad('No active exam attempt.', 409);
        if (sess.result || Date.now() > sess.end + GRACE) return noChange;
        const snapshot = await forSession(sess, ex);
        if (!snapshot || snapshot.id !== sess.examId) bad('The exam changed.', 409);
        const revision = number(b.revision ?? Date.now(), 0, Date.now() + 600_000, 'Answer revision');
        if (revision < (sess.revision || 0)) return noChange;
        const marks = Array.isArray(b.marks) ? [...new Set(b.marks.filter(n => Number.isInteger(n) && n >= 0 && n < snapshot.key.length))] : sess.marks;
        return { ...sess, ans: answers(b.ans, snapshot.key.length), marks, revision };
      });
      return { expired: Boolean(next.result) || Date.now() > next.end + GRACE, revision: next.revision };
    },
    async studentPdf(b) {
      const row = await auth.student(b.token);
      const sess = await read(sessionKey(row.exam_id));
      const ex = await forSession(sess, (await collection())[row.exam_tag]);
      if (!sess || !ex || sess.examId !== ex.id || sess.result || Date.now() > sess.end + GRACE) bad('Start an active test first.', 403);
      const b64 = await store.get(paperKey(ex.pdfBlob || ex.id));
      if (!b64) bad('The question paper is unavailable.', 404);
      return { b64 };
    },
    async studentSubmit(b) {
      const row = await auth.student(b.token);
      const sess = await read(sessionKey(row.exam_id));
      if (!sess || (b.attempt && b.attempt !== sess.start)) bad('No active exam attempt.', 409);
      const old = await read(resultKey(sess.examId, row.exam_id));
      if (old) return { result: old };
      const ex = await forSession(sess, (await collection())[row.exam_tag]);
      if (!ex || ex.id !== sess.examId) bad('The exam is unavailable.', 409);
      return { result: await finish(sess, ex, b.auto, b.ans, Number(b.revision) || 0) };
    },
    async examActivity(b) {
      const row = await auth.student(b.token);
      const type = string(b.kind, 25);
      if (!eventTypes.has(type)) bad('Unsupported activity event.');
      const ex = (await collection())[row.exam_tag];
      let recorded = false;
      const sess = await change(sessionKey(row.exam_id), null, old => {
        recorded = false;
        if (!old || (b.attempt && b.attempt !== old.start)) bad('No active exam attempt.', 409);
        if (old.result || Date.now() >= old.end) return noChange;
        if (Date.now() - (old.lastEvent || 0) < 1700) return noChange;
        recorded = true;
        return { ...old, lastEvent: Date.now(), violations: (old.violations || 0) + 1 };
      });
      if (recorded) {
        await store.setJSON(`exam-event:${sess.examId}:${sess.start}:${sess.violations}`, {
          examId: sess.examId, studentId: row.exam_id, kind: type, at: iso(), attempt: sess.start, count: sess.violations
        }, { onlyIfNew: true });
      }
      const snapshot = await forSession(sess, ex);
      const rules = policy(snapshot?.policy);
      const result = !sess.result && recorded && rules.action === 'submit' && sess.violations >= rules.threshold
        ? await finish(sess, snapshot, true)
        : sess.result;
      return { count: sess.violations || 0, warning: rules.warning, result };
    }
  };

  async function publicResults() {
    const exams = await collection();
    const out = {};
    for (const ex of Object.values(exams)) {
      if (!ex.showResults) continue;
      const scores = await rows(`res:${ex.id}:`);
      out[ex.tag] = {
        title: ex.title, results: scores.map(r => ({
          name: 'Anonymous', class_grade: r.class_grade, score: r.score,
          total: r.total, percent: r.percent, time_taken: r.time_taken
        }))
      };
    }
    return out;
  }

  async function examsFor(row) {
    const exams = await collection();
    const ex = exams[row.exam_tag];
    if (ex) await reconcile(await lookup(row.exam_id, ex), ex);
    return ex?.active ? [meta(ex)] : [];
  }

  return { actions, results, publicResults, examsFor, collection, maintenance: async () => finalizeAll(await collection()) };
}
