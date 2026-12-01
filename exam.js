"use strict";

let studentToken = '', pubData = {};
async function loadPublic() {
  try {
    const data = await api('publicInfo');
    pubData = data.results || {};
    setPublicContent(data.content || []);
    renderPublicResults();
  } catch { /* The public site can still show courses and contact details. */ }
}
    const xB64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
    // Escapes text, then allows chemistry shorthand: H_{2}O -> subscript, Ca^{2+} -> superscript
    const xTags = ['JEE', 'NEET'];
    const newExam = tag => ({ id: 'EX' + tag + Date.now(), tag, title: tag + ' Chemistry Test', duration: 60, correct: 1, negative: 0, active: false, showResults: false, key: [], hasPdf: false });

    let exams = { JEE: newExam('JEE'), NEET: newExam('NEET') }, exam = exams.JEE;
    let examResults = [], archive = [], xTag = null, xaCur = 'setup', xAdmin = false;
    let xInstrSnap = '', xStudent = null, xSess = null, xTimer, full = false, xResult = null;
    let examVersions = {};
    const queues = {};
    async function pullExamAdmin() {
        const data = await api('examAdminData', { token: adminToken });
        examVersions = Object.fromEntries(Object.entries(data.exams).map(([tag, ex]) => [tag, { id: ex.id, revision: ex.revision || 0 }]));
        exams = { JEE: newExam('JEE'), NEET: newExam('NEET'), ...data.exams };
        examResults = data.results;
        archive = data.archive || [];
    }
    function xSave(paper = exam) {
        const snapshot = structuredClone(paper);
        const tag = snapshot.tag;
        const request = (queues[tag] || Promise.resolve()).catch(() => {}).then(async () => {
            const expected = examVersions[tag] || {};
            const { exam: saved } = await api('examSave', { token: adminToken, tag, exam: snapshot, expectedId: expected.id, expectedRevision: expected.revision });
            examVersions[tag] = { id: saved.id, revision: saved.revision };
            loadPublic();
            return saved;
        });
        queues[tag] = request;
        return request;
    }
    function saveExamEdit(paper = exam) {
        return xSave(paper).catch(err => { showToast('Could not save exam', err.message, true); throw err; });
    }
    const xFmt = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s/3600), m = Math.floor(s%3600/60), q = s%60, p = n => String(n).padStart(2,'0'); return (h ? h + ':' : '') + p(m) + ':' + p(q); };
    const xResultsNow = () => examResults.filter(r => r.exam_id === exam.id);

    // ---------- PDF storage (IndexedDB) and reader (pdf.js) ----------
    let pdfReader;
    async function loadPdfReader() {
        if (!pdfReader) {
            pdfReader = import('/assets/pdf.min.mjs').then(lib => {
                lib.GlobalWorkerOptions.workerSrc = '/assets/pdf.worker.min.mjs';
                return lib;
            }).catch(error => { pdfReader = null; throw error; });
        }
        return pdfReader;
    }

    // ---------- Navigation ----------
    function showExamView(n) { document.querySelectorAll('.exam-view').forEach(v => v.classList.add('hidden')); X('ex-v-' + n).classList.remove('hidden'); window.scrollTo(0,0); }
    function openExamPortal() { X('exam-modal').classList.remove('hidden'); document.body.style.overflow = 'hidden'; showExamView('choose'); }
    function closeExamPortal() { if (xSess) return; if (document.fullscreenElement === X('exam-modal')) document.exitFullscreen().catch(() => {}); X('exam-modal').classList.add('hidden'); document.body.style.overflow = ''; xAdmin = false; xStudent = null; studentToken = ''; xTag = null; X('xs-id').value = ''; X('xs-pw').value = ''; X('xa-pw').value = ''; if (location.pathname.replace(/\/$/,'') === '/exam-portal') history.replaceState({},'', '/'); }
    window.onbeforeunload = e => { if (xSess) { e.preventDefault(); e.returnValue = ''; } };

    // ---------- Admin: credentials column in the existing Admin Portal ----------
    // ---------- Admin login & tabs ----------
    async function examAdminLogin(e) {
        e.preventDefault();
        try { const r = await api('adminLogin', { username: X('xa-id').value, password: X('xa-pw').value }); setAdminToken(r.token); await pullExamAdmin(); }
        catch (er) { return showToast('Access Denied', er.message, true); }
        xAdmin = true; X('xa-pw').value = ''; showExamView('admin'); xaPaper('JEE'); xaTab('setup');
    }
    async function openExamAdmin() {
        if (X('portal-dialog')?.open) X('portal-dialog').close();
        openExamPortal();
        try {
            await pullExamAdmin();
            xAdmin = true;
            showExamView('admin');
            xaPaper('JEE');
            xaTab('setup');
        } catch (error) { showExamView('alogin'); showToast('Exam access', error.message, true); }
    }
    function examAdminLogout() { xAdmin = false; setAdminToken(); showExamView('choose'); }
    async function xaRefreshResults() {
        try { examResults = (await api('examAdminData', { token: adminToken })).results; xaRenderR(); } catch (e) { showToast('Could not refresh results', e.message, true); }
    }
    function xaPaper(t) {
        xTag = t; exam = exams[t];
        xTags.forEach(k => X('xg-' + k).classList.toggle('on', k === t));
        xaTab(xaCur);
    }
    function xaTab(t) {
        xaCur = t; X('x-paperhdr').textContent = xTag + ' paper';
        ['setup', 'questions', 'results', 'events'].forEach(k => { X('xp-' + k).classList.toggle('hidden', k !== t); X('xt-' + k).classList.toggle('on', k === t); });
        if (t === 'setup') { X('x-title').value = exam.title; X('x-duration').value = exam.duration; X('x-correct').value = exam.correct; X('x-negative').value = exam.negative; X('x-active').checked = exam.active; X('x-showres').checked = exam.showResults; xaTotals();
            X('x-fullscreen').checked = exam.policy?.fullscreen !== false;
            X('x-policy').value = exam.policy?.action || 'warn';
            X('x-threshold').value = exam.policy?.threshold || 3;
            X('x-policy-message').value = exam.policy?.warning || ''; }
        if (t === 'questions') { xaRenderFiles(); xaArchives(); }
        if (t === 'results') { xaRenderR(); xaRefreshResults(); }
        if (t === 'events') xaEvents();
    }
    // Total marks = number of questions x marks for each question; negative marks are charged per wrong answer
    function xaTotals() {
        const n = exam.key.length, m = parseFloat(X('x-correct').value), g = parseFloat(X('x-negative').value), f = v => +v.toFixed(2);
        if (!(m > 0) || !(g >= 0)) { X('x-totals').innerHTML = 'Enter the marks for each question and the negative marks.'; return; }
        X('x-totals').innerHTML = n
            ? `<p>Questions in this paper: <b>${n}</b></p>
               <p>Total marks = ${n} questions &times; ${m} = <b>${f(n * m)}</b></p>
               <p>Each correct answer <b class="text-emerald-700">+${m}</b>, each wrong answer <b class="text-rose-600">-${g}</b>, unanswered <b>0</b></p>
               <p>Most that can be lost if every answer is wrong = ${n} &times; ${g} = <b class="text-rose-600">-${f(n * g)}</b></p>`
            : '<p>Total marks = number of questions &times; marks for each question. Upload the answer key to see the totals.</p>';
    }
    async function xaSaveSettings() {
        const d = Number(X('x-duration').value), c = Number(X('x-correct').value), n = Number(X('x-negative').value);
        const title = X('x-title').value.trim();
        if (!title || d < 1 || c <= 0 || n < 0) return showToast('Check settings', 'Title, time and marks are required.', true);
        const why = xReady(exam);
        if (X('x-active').checked && why) return showToast('Paper not ready', why, true);
        const paper = { ...exam, title, duration: d, correct: c, negative: n, active: X('x-active').checked,
            showResults: X('x-showres').checked, policy: {
                fullscreen: X('x-fullscreen').checked, action: X('x-policy').value,
                threshold: Number(X('x-threshold').value), warning: X('x-policy-message').value
            } };
        try {
            const saved = await saveExamEdit(paper);
            exams[paper.tag] = saved;
            if (xTag === paper.tag) exam = saved;
            showToast('Settings saved', paper.active ? 'Exam is open for students.' : 'Exam is closed.');
        } catch {}
    }
    async function xaNewExam() {
        if (!confirm('Create a new ' + xTag + ' paper? The current paper will leave the exam list. Existing results will stay in Reports.')) return;
        const paper = newExam(xTag);
        try {
            const saved = await saveExamEdit(paper);
            exams[paper.tag] = saved;
            if (xTag === paper.tag) { exam = saved; xaTab('setup'); }
            showToast('New exam created', 'Upload the question paper and answer key.');
        } catch {}
    }
    let examEvents = [];
    async function xaEvents() {
        X('x-events-list').textContent = 'Loading activity…';
        try {
            examEvents = (await api('examViolations', { token: adminToken, examId: exam.id })).events;
            X('x-events-list').innerHTML = examEvents.length ? '<ul class="event-list">' + examEvents.map(r => '<li>' + xe(displayTime(r.at)) + ' · ' + xe(r.studentId) + ' · ' + xe(r.kind) + '</li>').join('') + '</ul>' : '<p>No recorded activity.</p>';
        } catch (error) { X('x-events-list').textContent = error.message; }
    }
    function xaExportEvents() {
        downloadBlob('exam-activity.csv', csvRows([['Time','Student ID','Event','Count'], ...examEvents.map(r => [r.at,r.studentId,r.kind,r.count])]));
    }

    // ---------- Admin: question paper PDF + answer key PDF ----------
    const xIsPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    function xReady(ex) {
        if (!ex.hasPdf) return 'Upload the question paper PDF first.';
        if (!ex.key.length) return 'Upload the answer key PDF (or enter the number of questions and answers).';
        const miss = ex.key.reduce((a, k, i) => k ? a : a.concat(i + 1), []);
        return miss.length ? 'Answer key is missing for Q' + miss.slice(0, 5).join(', Q') + (miss.length > 5 ? ' and ' + (miss.length - 5) + ' more.' : '.') : '';
    }
    function xaRenderFiles() {
        X('x-warn').classList.toggle('hidden', !(xResultsNow().length));
        X('x-qinfo').innerHTML = exam.hasPdf ? `<span class="text-emerald-700 font-semibold">Uploaded:</span> ${xe(exam.pdfName)} (${exam.pdfPages} pages, ${Math.round(exam.pdfSize / 1024)} KB)` : 'No question paper uploaded yet.';
        X('x-pdf-actions').classList.toggle('hidden', !exam.hasPdf);
        X('x-qmeta').value = (exam.questionMeta || []).map(x => [x.topic, x.difficulty].join(' | ')).join('\n');
        X('x-kinfo').innerHTML = exam.keyName ? `Last key file: ${xe(exam.keyName)}` : 'No answer key uploaded yet.';
        X('x-nq').value = exam.key.length || '';
        X('x-keygrid').innerHTML = exam.key.map((k, i) => `<label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 border ${k ? 'border-slate-200' : 'border-rose-400 bg-rose-50'} rounded-lg px-2 py-1">Q${i + 1}
            <select onchange="xaSetKey(${i}, this.value)" class="ml-auto bg-transparent text-xs"><option value="">-</option>${['A','B','C','D'].map(c => `<option ${c === k ? 'selected' : ''}>${c}</option>`).join('')}</select></label>`).join('');
        const why = xReady(exam);
        X('x-keystat').innerHTML = exam.key.length ? (why ? `<span class="text-rose-600">${xe(why)}</span>` : '<span class="text-emerald-700 font-semibold">Paper and key are complete. You can open the exam in Settings.</span>') : '';
    }
    async function xaUploadQ(input) {
        const file = input.files[0], ex = exam;
        input.value = '';
        if (!file) return;
        if (!xIsPdf(file) || file.size > 4 * 1024 ** 2) return showToast('Choose a PDF under 4 MB', 'Use a valid question paper PDF.', true);
        const status = X('x-upload-status');
        status.textContent = 'Reading question paper…';
        input.disabled = true;
        try {
            const reader = await loadPdfReader();
            const buffer = await file.arrayBuffer();
            const pdf = await reader.getDocument(pdfOptions(buffer.slice(0))).promise;
            status.textContent = 'Uploading to shared storage…';
            const { blob } = await api('adminPutPdf', { token: adminToken, id: ex.id, b64: xB64(buffer) });
            const paper = { ...ex, hasPdf: true, pdfBlob: blob, pdfName: file.name, pdfPages: pdf.numPages, pdfSize: file.size };
            await pdf.destroy();
            await saveExamEdit(paper);
            Object.assign(ex, paper);
            if (exam === ex) xaRenderFiles();
            showToast('Question paper saved', file.name);
        } catch (error) { showToast('Upload failed', error.message, true); }
        finally { status.textContent = ''; input.disabled = false; }
    }
    async function xaDownloadPaper(download, paperId = exam.id) {
        try {
            const { b64, name } = await api('adminGetPdf', { token: adminToken, id: paperId });
            const bytes = Uint8Array.from(atob(b64), char => char.charCodeAt(0));
            const blob = new Blob([bytes], { type: 'application/pdf' });
            if (download) return downloadBlob(name, blob);
            const dialog = X('exam-paper-dialog');
            const target = X('exam-paper-preview');
            target.textContent = 'Loading ' + name + '…';
            dialog.showModal();
            const reader = await loadPdfReader();
            const pdf = await reader.getDocument(pdfOptions(bytes)).promise;
            target.replaceChildren();
            try {
                for (let i = 1; i <= pdf.numPages && dialog.open; i++) {
                    await renderPdfPage(pdf, i, target, 700);
                }
            } finally { await pdf.destroy(); }
        } catch (error) {
            if (X('exam-paper-dialog').open) X('exam-paper-preview').textContent = error.message;
            showToast('Question paper unavailable', error.message, true);
        }
    }
    function xaArchives() {
        const query = X('archive-search').value.trim().toLowerCase();
        const list = archive.filter(p => p.hasPdf && [p.title, p.tag, p.pdfName].join(' ').toLowerCase().includes(query));
        X('archive-papers').innerHTML = list.length ? list.map(p =>
            '<p class="py-2 border-b">' + xe(p.title) + ' · ' + xe(p.tag) + ' <button type="button" class="xbtn xbtn-l" data-id="' + xe(p.id) + '" onclick="xaDownloadPaper(true,this.dataset.id)">Download</button></p>'
        ).join('') : '<p>No archived papers match.</p>';
    }
    function pdfOptions(data) {
        return { data, isEvalSupported: false, cMapUrl:'/assets/pdf/cmaps/', cMapPacked:true,
            standardFontDataUrl:'/assets/pdf/standard_fonts/', wasmUrl:'/assets/pdf/wasm/', useWasm:false };
    }
    async function renderPdfPage(pdf, index, target, maxWidth) {
        const page = await pdf.getPage(index);
        const width = Math.min(Math.max(260, target.clientWidth - 24), maxWidth);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width * dpr });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = viewport.width / dpr + 'px';
        canvas.style.height = viewport.height / dpr + 'px';
        canvas.className = 'mx-auto mb-3 bg-white shadow rounded';
        canvas.setAttribute('aria-label', 'Question paper page ' + index);
        target.append(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        page.cleanup();
    }
    async function xaDeletePaper() {
        if (!confirm('Remove the question paper and close this exam? Students already taking it can finish.')) return;
        const ex = exam;
        const paper = { ...ex, hasPdf: false, active: false };
        delete paper.pdfBlob; delete paper.pdfName; delete paper.pdfPages; delete paper.pdfSize;
        try {
            const saved = await saveExamEdit(paper);
            exams[ex.tag] = saved;
            if (exam === ex) { exam = saved; xaRenderFiles(); }
        } catch {}
    }
    async function xaSaveTopics() {
        const ex = exam;
        const lines = X('x-qmeta').value.split('\n');
        const questionMeta = ex.key.map((_, i) => {
            const [topic = '', difficulty = ''] = (lines[i] || '').split('|').map(x => x.trim());
            return { topic, difficulty };
        });
        try { await saveExamEdit({ ...ex, questionMeta }); ex.questionMeta = questionMeta; showToast('Question details saved', 'New attempts will use these topics.'); } catch {}
    }
    // Reads text lines out of a pdf.js text layer (items grouped by vertical position)
    function xPdfLines(items) {
        const rows = [];
        items.forEach(it => { if (!it.str.trim()) return; const y = Math.round(it.transform[5] / 3); let r = rows.find(q => q.y === y); if (!r) rows.push(r = { y, t: [] }); r.t.push({ x: it.transform[4], s: it.str }); });
        return rows.sort((a, b) => b.y - a.y).map(r => r.t.sort((a, b) => a.x - b.x).map(t => t.s).join(' ')).join('\n');
    }
    // Finds answers written like "1. A", "2-C", "Q3: b", "4 (D)" and returns ['A','C',...] (null where missing)
    function parseKeyText(text) {
        const t = text.replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ');
        const grab = re => { const m = {}; let x; while ((x = re.exec(t))) { const q = +x[1]; if (q >= 1 && q <= 300 && !(q in m)) m[q] = x[2].toUpperCase(); } return m; };
        let m = grab(/(?:^|[^\d.])(?:Q(?:ue)?\.?\s*)?(\d{1,3})\s*[.):\-=]?\s*\(?\s*([A-Da-d])\s*\)?(?![A-Za-z0-9])/g);
        if (Object.keys(m).length < 3) { const d = grab(/(?:^|[^\d.])(?:Q(?:ue)?\.?\s*)?(\d{1,3})\s*[.):\-=]\s*\(?\s*([1-4])\s*\)?(?![A-Za-z0-9])/g); m = {}; Object.keys(d).forEach(q => m[q] = 'ABCD'[+d[q] - 1]); }
        const qs = Object.keys(m).map(Number); if (!qs.length) return [];
        const max = Math.max(...qs); let run = 0; while (m[run + 1]) run++;
        const n = qs.length >= 0.8 * max ? max : run;
        return n ? Array.from({ length: n }, (_, i) => m[i + 1] || null) : [];
    }
    async function xaUploadKey(inp) {
        const f = inp.files[0], ex = exam; inp.value = ''; if (!f) return;
        if (!xIsPdf(f)) return showToast('Not a PDF', 'Please choose a PDF file.', true);
        if (f.size > 30 * 1024 * 1024) return showToast('File too large', 'Maximum size is 30 MB.', true);
        
        try {
            const reader = await loadPdfReader();
            const pdf = await reader.getDocument(pdfOptions(await f.arrayBuffer())).promise; let text = '';
            for (let p = 1; p <= pdf.numPages; p++) text += xPdfLines((await (await pdf.getPage(p)).getTextContent()).items) + '\n';
            const key = parseKeyText(text); ex.keyName = f.name;
            if (key.length) ex.key = key;
            if (ex.key.includes(null)) ex.active = false;
            await pdf.destroy();
            await saveExamEdit(ex); if (exam === ex) xaRenderFiles();
            if (key.length) showToast('Answer key read', key.length + ' answers found. Please check them below.');
            else showToast('Could not read answers', 'No answers like "1. A" found (a scanned PDF?). Enter the number of questions and set answers below.', true);
        } catch (e) { showToast('Upload failed', 'This PDF could not be read.', true); }
    }
    function xaSetKey(i, v) { exam.key[i] = v || null; if (!v) exam.active = false; saveExamEdit().catch(() => {}); xaRenderFiles(); }
    function xaApplyN() {
        const n = parseInt(X('x-nq').value);
        if (!(n >= 1 && n <= 300)) return showToast('Check number', 'Enter a number between 1 and 300.', true);
        exam.key = Array.from({ length: n }, (_, i) => exam.key[i] || null); if (exam.key.includes(null)) exam.active = false; saveExamEdit().catch(() => {}); xaRenderFiles();
    }

    // ---------- Admin: results ----------

    function xaRenderR() {
        const rs = xResultsNow().slice().sort((a, b) => b.score - a.score || a.time_taken - b.time_taken);
        X('x-rlist').innerHTML = rs.length ? rs.map(r => `<tr><td class="p-2 font-semibold">${xe(r.student_id)}</td><td class="p-2">${xe(r.name)}</td><td class="p-2 font-bold">${r.score} / ${r.total}</td>
            <td class="p-2">${r.correct} / ${r.wrong} / ${r.blank}</td><td class="p-2">${r.gained === undefined ? '-' : '+' + r.gained + ' / -' + r.lost}</td><td class="p-2">${xe(r.percent)}%</td><td class="p-2">${xFmt(r.time_taken)}${r.auto ? ' (auto)' : ''}</td><td class="p-2 text-[10px] text-slate-500">${xe(r.submitted_at)}</td>
            <td class="p-2"><button onclick="xaResetAttempt(this.dataset.id)" data-id="${xe(r.id)}" class="text-rose-600 font-semibold">Reset</button></td></tr>`).join('')
            : '<tr><td colspan="9" class="p-4 text-center text-slate-400">No submissions yet</td></tr>';
    }
    async function xaResetAttempt(id) {
        const r = examResults.find(x => x.id === id); if (!r || !confirm('Delete this result and let the student attempt again?')) return;
        try { await api('adminDelResults', { token: adminToken, examId: r.exam_id, sid: r.student_id }); } catch (e) { return showToast('Server error', e.message, true); }
        examResults = examResults.filter(x => x.id !== id); xaRenderR(); loadPublic();
    }
    function xaExport() {
        const rs = xResultsNow(); if (!rs.length) return showToast('Nothing to export', 'No submissions yet.', true);
        const cols = ['student_id','name','class_grade','score','total','gained','lost','correct','wrong','blank','percent','time_taken','submitted_at'];
        downloadBlob('exam-results-' + xTag + '.csv', csvRows([cols, ...rs.map(r => cols.map(c => r[c]))]));
    }

    // ---------- Student: login, instructions ----------
    function xMessage(title, body, r) {
        xResult = r || null;
        X('d-download').classList.toggle('hidden', !r);
        X('d-title').textContent = title; X('d-body').textContent = body;
        const st = X('d-stats'); st.classList.toggle('hidden', !r);
        if (r) st.innerHTML = [['Score', r.score + ' / ' + r.total], ['Percentage', r.percent + '%'], ['Accuracy', (r.accuracy ?? (r.correct + r.wrong ? Math.round(100 * r.correct / (r.correct + r.wrong)) : 0)) + '%'], ['Time', xFmt(r.time_taken)], ['Right / Wrong / Blank', r.correct + ' / ' + r.wrong + ' / ' + r.blank]].concat(r.gained === undefined ? [] : [['Marks gained', '+' + r.gained], ['Negative marks', '-' + r.lost], ['Total marks', r.total]])
            .map(([l, v]) => `<div class="bg-slate-50 rounded-lg p-3"><div class="font-bold text-slate-900">${xe(v)}</div><div class="text-slate-500 text-[11px]">${xe(l)}</div></div>`).join('');
        X('d-breakdown').innerHTML = r ? [['Topic performance',r.topics],['Difficulty performance',r.difficulty]].filter(([,g]) => g && Object.keys(g).length).map(([label,group]) =>
            '<div><h4 class="font-bold">' + label + '</h4><ul>' + Object.entries(group).map(([key,count]) =>
                '<li class="text-sm">' + xe(key) + ' · ' + xe(count.correct) + ' correct, ' + xe(count.wrong) + ' wrong, ' + xe(count.blank) + ' blank</li>'
            ).join('') + '</ul></div>'
        ).join('') : '';
        showExamView('done');
    }
    function xsDownloadResult() {
        if (!xResult) return;
        const fields = ['title','score','total','accuracy','percent','correct','wrong','blank','time_taken','topics','difficulty','submitted_at'];
        downloadBlob('chemistry-exam-result.csv', csvRows([fields, fields.map(field => xResult[field])]));
    }
    async function studentLogin(e) {
        e.preventDefault(); let r;
        try { r = await api('studentLogin', { id: X('xs-id').value, pw: X('xs-pw').value }); } catch (er) { return showToast('Login failed', er.message, true); }
        xStudent = r.student; studentToken = r.token || '';
        if (r.status === 'notag') return xMessage('No paper allocated', 'Your teacher has not allocated a JEE or NEET paper to you yet.');
        if (r.status === 'done') return xMessage('Test already submitted', 'You have already completed "' + r.title + '". This is your personal result.', r.result);
        if (r.status === 'closed') return xMessage('No exam available', 'There is no exam open right now. Please check with your teacher.');
        const m = r.meta; xTag = m.tag;
        exam = { id: m.examId, tag: m.tag, title: m.title, duration: m.duration, correct: m.correct, negative: m.negative, key: new Array(m.n).fill(''), pdfPages: m.pages, policy: m.policy };
        if (r.status === 'resume') { xSess = xsSession(r); return xsRun(); }
        xBuildInstr(); X('i-agree').checked = false; X('i-start').disabled = true; showExamView('instr');
    }
    // Instructions are generated from the marks, negative marking, time and paper the admin has set right now
    function xBuildInstr() {
        const n = exam.key.length, m = exam.correct, g = exam.negative, f = v => +v.toFixed(2);
        xInstrSnap = [m, g, exam.duration, n].join('|');
        X('i-title').textContent = exam.title + ' (' + xTag + ')'; X('i-student').textContent = xStudent.student_name + ' (' + xStudent.exam_id + ')';
        const cell = (v, l, c) => `<div class="rounded-lg border border-slate-200 bg-slate-50 p-2"><div class="font-bold ${c || 'text-slate-900'}">${v}</div><div class="text-[10px] text-slate-500">${l}</div></div>`;
        X('i-scheme').innerHTML = cell(n, 'Questions') + cell(exam.duration + ' min', 'Time') + cell(f(n * m), 'Total marks')
            + cell('+' + m, 'Each correct', 'text-emerald-700') + cell(g > 0 ? '-' + g : '0', 'Each wrong', g > 0 ? 'text-rose-600' : '') + cell('0', 'Unanswered');
        X('i-list').innerHTML = [
            `This test has <b>${n}</b> multiple-choice questions (question paper: ${exam.pdfPages} page(s)) and must be finished in <b>${exam.duration} minutes</b>.`,
            `Each correct answer gives <b>+${m}</b> mark(s). Total marks = ${n} questions &times; ${m} = <b>${f(n * m)}</b>.`,
            g > 0 ? `Each wrong answer deducts <b>${g}</b> mark(s) (negative marking). If every answer were wrong you would lose ${n} &times; ${g} = <b>${f(n * g)}</b> marks. Your score = marks for correct answers minus negative marks.`
                  : 'There is <b>no negative marking</b>: wrong answers do not reduce your score.',
            'Questions you leave unanswered get zero marks and no negative marking.',
            'Switching away, leaving requested fullscreen, copying or printing may be recorded. Screenshots outside the browser cannot be blocked.',
            exam.policy?.action === 'submit' ? 'After ' + exam.policy.threshold + ' logged violations, your saved answers are submitted.' : 'The exam shows a warning when it detects a monitored event.',
            'The timer starts when you click Start Test and cannot be paused.',
            'The question paper is shown as a PDF. Scroll through it and mark your answers in the Answer Sheet by tapping A, B, C or D next to the question number.',
            'Tap the same option again to clear an answer. Your answers are saved as you go.',
            'If your browser closes, log in again to resume. The timer keeps running.',
            'The test submits automatically when time is over. You can also click Submit Test when finished; submitted answers cannot be changed.'
        ].map(t => `<li>${t}</li>`).join('');
    }
    function xsLeave() { xStudent = null; studentToken = ''; showExamView('choose'); }
    async function xsStart() {
        X('i-start').disabled = true;
        if (exam.policy?.fullscreen && document.fullscreenEnabled) {
            try { await X('exam-modal').requestFullscreen(); full = true; } catch { full = false; }
        }
        try {
            const r = await api('studentStart', { token: studentToken, snap: xInstrSnap });
            if (r.changed) {
                const m = r.meta; Object.assign(exam, { title: m.title, duration: m.duration, correct: m.correct, negative: m.negative, key: new Array(m.n).fill(''), pdfPages: m.pages, policy: m.policy });
                xBuildInstr(); X('i-agree').checked = false;
                if (document.fullscreenElement === X('exam-modal')) document.exitFullscreen().catch(() => {});
                return showToast('Instructions updated', 'The exam settings changed. Please read the instructions again.', true);
            }
            xSess = xsSession(r); xsRun();
        } catch (er) { if (document.fullscreenElement === X('exam-modal')) document.exitFullscreen().catch(() => {}); showToast('Could not start', er.message, true); X('i-start').disabled = !X('i-agree').checked; }
    }

    // ---------- Student: test ----------
    function xsRun() {
        lastActivity = 0;
        X('t-title').textContent = exam.title + ' (' + xTag + ')'; X('t-student').textContent = xStudent.student_name + ' (' + xStudent.exam_id + ')';
        showExamView('test'); xsBuildSheet(); xsTick(); if (!xSess) return;
        clearInterval(xTimer); xTimer = setInterval(xsTick, 1000); xsShowPdf();
    }
    function xsTick() {
        if (!xSess) return;
        const left = (xSess.end - Date.now()) / 1000;
        X('t-timer').textContent = xFmt(left); X('t-timer').style.background = left <= 300 ? '#e11d48' : '';
        if (left <= 0) xsSubmit(true);
    }
    async function xsShowPdf() {
        const box = X('t-pdf'); box.innerHTML = '<p class="text-xs text-slate-600 p-4">Loading question paper...</p>';
        try {
            const reader = await loadPdfReader();
            const r = await api('studentPdf', { token: studentToken }), bin = atob(r.b64), buf = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) buf[k] = bin.charCodeAt(k);
            const pdf = await reader.getDocument(pdfOptions(buf)).promise; box.innerHTML = '';
            try {
                for (let p = 1; p <= pdf.numPages && xSess; p++) await renderPdfPage(pdf,p,box,900);
            } finally { await pdf.destroy(); }
        } catch (e) { box.innerHTML = '<p class="p-4 text-sm text-rose-600">The question paper could not be loaded. Please tell your teacher. (Check your internet connection and reload the page.)</p>'; }
    }
    let xSaveT, xSubmitting = false, xBlockUntil = 0, lastActivity = 0;
    function xsSession(data) {
        const key = `dcc-draft:${exam.id}:${xStudent.exam_id}:${data.attempt}`;
        const session = { key, attempt: data.attempt, end: Date.now() + data.remaining,
            ans: data.ans || {}, marks: data.marks || [], revision: data.revision || 0, pending: false };
        try {
            const draft = JSON.parse(safeStore('localStorage', key) || 'null');
            if (draft?.revision > session.revision) Object.assign(session, draft, { pending: true });
        } catch {}
        return session;
    }
    function xsBuildSheet() {
        X('t-sheet').innerHTML = exam.key.map((_, i) => `<div id="xr-${i}" class="exam-answer-row"><span id="xn-${i}">${i + 1}</span>${[0, 1, 2, 3].map(j => `<button onclick="xsPick(${i},${j})" class="xbub">${'ABCD'[j]}</button>`).join('')}<button class="exam-mark" onclick="xsMark(${i})" aria-label="Mark question ${i + 1} for review">★</button></div>`).join('');
        X('t-palette').innerHTML = exam.key.map((_, i) => `<button id="xpal-${i}" onclick="X('xr-${i}').scrollIntoView({block:'nearest'})">${i + 1}</button>`).join('');
        exam.key.forEach((_, i) => xsPaint(i));
        xsCount();
        if (xSess.pending) xsPush();
    }
    function xsPaint(i) {
        const a = xSess.ans[i], marked = xSess.marks.includes(i);
        X('xr-' + i).querySelectorAll('.xbub').forEach((b, j) => { b.classList.toggle('sel', a === j); b.setAttribute('aria-pressed', String(a === j)); });
        X('xr-' + i).querySelector('.exam-mark').setAttribute('aria-pressed', String(marked));
        const item = X('xpal-' + i);
        item.classList.toggle('answered', a !== undefined);
        item.classList.toggle('marked', marked);
        item.setAttribute('aria-label', 'Question ' + (i + 1) + (marked ? ', marked for review' : a === undefined ? ', unanswered' : ', answered'));
    }
    function xsCount() { X('t-count').textContent = Object.keys(xSess.ans).length + ' of ' + exam.key.length + ' answered'; }
    function xsEdit(i) {
        xSess.revision = Math.max(Date.now(), xSess.revision + 1);
        xSess.pending = true;
        const { ans, marks, revision } = xSess;
        safeStore('localStorage', xSess.key, JSON.stringify({ ans, marks, revision }));
        xsPaint(i); xsCount(); clearTimeout(xSaveT); xSaveT = setTimeout(xsPush, 500);
    }
    function xsPick(i, j) {
        if (!xSess || Date.now() >= xSess.end) return;
        if (xSess.ans[i] === j) delete xSess.ans[i]; else xSess.ans[i] = j;
        xsEdit(i);
    }
    function xsMark(i) {
        if (!xSess || Date.now() >= xSess.end) return;
        xSess.marks = xSess.marks.includes(i) ? xSess.marks.filter(n => n !== i) : [...xSess.marks, i];
        xsEdit(i);
    }
    async function xsPush(keepalive = false) {
        const s = xSess;
        if (!s?.pending) return;
        const { ans, marks, revision, attempt } = s;
        try {
            await api('studentSave', { token: studentToken, ans, marks, revision, attempt }, { keepalive });
            if (s.revision === revision) { s.pending = false; X('t-save-state').textContent = 'Saved'; }
        } catch {
            if (xSess === s) {
                X('t-save-state').textContent = 'Offline or pending · saved on this device';
                clearTimeout(xSaveT); xSaveT = setTimeout(xsPush, 3900);
            }
        }
    }
    function xsFinish(r, heading) {
        if (!xSess) return;
        safeStore('localStorage', xSess.key, null);
        xSess = null; xSubmitting = false; clearInterval(xTimer); clearTimeout(xSaveT);
        if (document.fullscreenElement === X('exam-modal')) document.exitFullscreen().catch(() => {});
        full = false; loadPublic();
        xMessage(heading, 'Your answers have been recorded.', r);
    }
    async function xsSubmit(auto) {
        const s = xSess;
        if (!s || xSubmitting || (auto && Date.now() < xBlockUntil)) return;
        if (!auto && !confirm('Submit your ' + Object.keys(s.ans).length + ' saved answers now?')) return;
        xSubmitting = true;
        X('t-save-state').textContent = 'Submitting…';
        try {
            const { result } = await api('studentSubmit', { token: studentToken, ans: s.ans, revision: s.revision, attempt: s.attempt, auto: !!auto });
            xsFinish(result, auto ? 'Time is up. Exam submitted.' : 'Exam submitted');
        } catch (error) {
            xSubmitting = false;
            if (auto) xBlockUntil = Date.now() + 4800;
            X('t-save-state').textContent = 'Submission pending';
            showToast('Could not submit', error.message + (auto ? ' Retrying automatically.' : ''), true);
        }
    }
    async function xsActivity(kind, keepalive = false) {
        if (!xSess || xSubmitting || Date.now() - lastActivity < 1800) return;
        lastActivity = Date.now();
        const s = xSess;
        if (s.pending) await xsPush(keepalive);
        try {
            const reply = await api('examActivity', { token: studentToken, kind, attempt: s.attempt }, { keepalive });
            if (xSess !== s) return;
            if (reply.result) return xsFinish(reply.result, 'Exam submitted under the monitoring policy');
            showToast('Exam activity recorded', reply.warning);
        } catch { X('t-save-state').textContent = 'Connection lost · check your network'; }
    }
    addEventListener('online', () => xsPush());
    addEventListener('blur', () => xsActivity('blur'));
    addEventListener('pagehide', () => xsActivity('navigate', true));
    addEventListener('beforeunload', event => { if (xSess) { event.preventDefault(); event.returnValue = ''; } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) xsActivity('hidden', true); });
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement && full) { full = false; xsActivity('fullscreen-exit'); }
    });
    document.addEventListener('copy', event => { if (xSess) { event.preventDefault(); xsActivity('copy'); } });
    addEventListener('beforeprint', () => xsActivity('print'));

    // ---------- Public results on home page (one table per paper) ----------
    function renderPublicResults() {
        const wrap = X('public-results-wrap'), cards = []; let n = 0;
        xTags.forEach(t => {
            const d = pubData[t]; if (!d || !d.results.length) return;
            const rs = d.results.slice().sort((a, b) => b.score - a.score || a.time_taken - b.time_taken); n += rs.length;
            const rows = rs.map(r => {
                const rank = 1 + rs.filter(x => x.score > r.score).length;
                return `<tr class="hover:bg-slate-50"><td class="p-3 font-bold ${rank <= 3 ? 'text-brand-700' : 'text-slate-500'}">${rank}</td><td class="p-3 font-semibold text-slate-900">${xe(r.name)}</td>
                    <td class="p-3">${xe(r.class_grade)}</td><td class="p-3 font-bold">${r.score} / ${r.total}</td><td class="p-3">${xe(r.percent)}%</td><td class="p-3 text-slate-500">${xFmt(r.time_taken)}</td></tr>`;
            }).join('');
            cards.push(`<div class="bg-white text-slate-800 rounded-2xl shadow-xl overflow-hidden">
                <div class="px-4 py-3 bg-slate-100 flex justify-between items-center gap-3"><h3 class="font-bold text-sm text-slate-900">${t}: ${xe(d.title)}</h3><span class="text-xs text-slate-500">${rs.length} appeared</span></div>
                <div class="overflow-x-auto"><table class="w-full text-left text-sm"><thead class="text-slate-700 text-xs font-bold border-b border-slate-200"><tr><th class="p-3">Rank</th><th class="p-3">Student</th><th class="p-3">Class</th><th class="p-3">Score</th><th class="p-3">Percentage</th><th class="p-3">Time Taken</th></tr></thead>
                <tbody class="divide-y divide-slate-100">${rows}</tbody></table></div></div>`);
        });
        wrap.innerHTML = cards.length ? cards.join('') : '<div class="bg-white text-slate-400 text-sm text-center rounded-2xl shadow-xl p-6">Results will be published here once students complete the test.</div>';
        X('results-subtitle').textContent = n ? n + ' student' + (n > 1 ? 's' : '') + ' have appeared in the online tests' : 'Published scores appear here when enabled.';
    }

document.addEventListener('DOMContentLoaded', () => { if (X('public-results-wrap')) { renderPublicResults(); loadPublic(); } });

document.addEventListener('DOMContentLoaded', () => { if (location.pathname.replace(/\/$/,'') === '/exam-portal') openExamPortal(); });
