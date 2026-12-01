'use strict';

(() => {
  const routeKind = { '/admin':'admin', '/class-portal':'class', '/parent-portal':'parent' };
  const root = () => X('portal-app');
  const dialog = () => X('portal-dialog');
  const formData = form => Object.fromEntries(new FormData(form));
  const textLines = v => String(v || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const numberText = v => Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
  const empty = message => `<p class="portal-empty">${xe(message)}</p>`;
  const status = `<p class="portal-status" data-status role="status" aria-live="polite"></p>`;
  const act = (label, action, id = '', extra = '') => `<button type="button" class="btn btn-line ${extra}" data-action="${action}" data-id="${xe(id)}">${xe(label)}</button>`;
  const plain = (label, action, id = '') => `<button type="button" class="text-action" data-action="${action}" data-id="${xe(id)}">${xe(label)}</button>`;
  const text = (label, name, value = '', options = '') => `<label>${xe(label)}<input name="${name}" value="${xe(value)}" ${options}></label>`;
  const area = (label, name, value = '', rows = 3) => `<label>${xe(label)}<textarea name="${name}" rows="${rows}">${xe(value)}</textarea></label>`;
  const choice = (label, name, options, value = '', required = false) => `<label>${xe(label)}<select name="${name}" ${required ? 'required' : ''}>${options.map(entry => {
    const [key, label] = Array.isArray(entry) ? entry : [entry, entry];
    return `<option value="${xe(key)}" ${String(value) === String(key) ? 'selected' : ''}>${xe(label)}</option>`;
  }).join('')}</select></label>`;
  const check = (label, name, value) => `<label class="check-field"><input type="checkbox" name="${name}" ${value ? 'checked' : ''}> ${xe(label)}</label>`;
  const calendar = (label, name, value, required = true) => text(label + ' (IST)', name, indiaInput(value), `type="datetime-local" ${required ? 'required' : ''}`);
  const form = (kind, body, label = 'Save') => `<form class="portal-form" data-form="${kind}">${body}${status}<button type="submit" class="btn">${label}</button></form>`;
  const fields = (...pieces) => `<div class="form-grid">${pieces.join('')}</div>`;
  const stats = rows => `<div class="portal-stats">${rows.map(([label,value]) => `<div><span>${xe(label)}</span><strong>${xe(value)}</strong></div>`).join('')}</div>`;
  const studentLabel = s => [s.name,s.sid,s.grade,s.batch].filter(Boolean).join(' · ');
  const studentSelect = (students, value = '', label = 'Student') => choice(label, 'sid', [['','Select a student'], ...students.map(s => [s.sid,studentLabel(s)])], value, true);
  const table = (head, rows, { filter = 'Search', escape = true } = {}) => !rows.length ? empty('No records yet.') :
    `<div class="table-group">${filter ? `<label class="table-filter">${xe(filter)}<input data-filter type="search" placeholder="Type to filter"></label>` : ''}<div class="scroll-table"><table><thead><tr>${head.map(h => `<th scope="col">${xe(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map((cell,i) => `<td data-label="${xe(head[i])}">${escape ? xe(cell) : cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  const withAction = (headers, rows, options) => table(headers, rows.map(row => row.map((v,i) => i === row.length - 1 ? v : xe(v))), { ...options, escape: false });
  const noBlank = value => value || '—';
  const cards = children => children.length ? `<div class="portal-cards">${children.join('')}</div>` : empty('No records available.');
  const card = (title, meta, body, buttons = '') => `<article class="portal-card"><h3>${xe(title)}</h3>${meta ? `<small>${xe(meta)}</small>` : ''}${body ? `<p>${xe(body)}</p>` : ''}${buttons ? `<div class="actions">${buttons}</div>` : ''}</article>`;
  const dateStamp = r => {
    const value = r.submitted_iso || r.at || r.day || r.created_iso || r.createdAt;
    if (value) return value;
    const legacy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(r.submitted_at || '');
    return legacy ? [legacy[3],legacy[2].padStart(2,'0'),legacy[1].padStart(2,'0')].join('-') : '';
  };
  const fmtDuration = n => n ? Math.round(n / 60) + ' min' : '—';
  const bytesDate = v => v ? displayTime(v) : '—';

  const studentTabs = [
    ['overview','Dashboard'], ['profile','My Profile'], ['courses','My Courses'], ['live','Live Classes'],
    ['recordings','Recorded Classes'], ['exams','Examinations'], ['results','Results'], ['attendance','Attendance'],
    ['announcements','Announcements'], ['doubts','Doubt Support'], ['quiz','Live Quizzes'], ['ai','Chemistry Assistant']
  ];
  const adminTabs = [
    ['overview','Dashboard'], ['admissions','Admissions','admissions'], ['students','Students','admissions'],
    ['batches','Batches','classes'], ['live','Live Classes','classes'], ['recordings','Recordings & Access','classes'],
    ['attendance','Attendance','classes'], ['announcements','Announcements','classes'], ['doubts','Doubt Support','classes'],
    ['quizzes','Live Quizzes','classes'], ['exams','Exams & Papers','exams'], ['enquiries','Enquiries','admissions'],
    ['demos','Demo Bookings','admissions'], ['people','Parent Accounts','people'], ['content','Website Content','content'],
    ['reports','Analytics & Exports','reports'], ['settings','Security & Admins','settings'], ['password','My Password']
  ];
  let kind = 'class', role, token, view = 'overview', page = {}, summary = {}, screen = {}, activeQuiz, quizTimer;
  let reportSelection = {}, reportRows = [], courseDefaults = [], reportKind = 'results', loadVersion = 0;

  function opts() { return { token: role === 'admin' ? adminToken : token }; }
  function call(action, body = {}) { return api(action, { ...opts(), ...body }); }
  function pageName() { return kind === 'parent' ? 'Parent Portal' : kind === 'admin' ? 'Administration' : 'Class Portal'; }

  function loginScreen(selected = role) {
    role = selected;
    const choices = kind === 'class' ? `<div class="portal-role">${act('Student Login','login-role','student')}${act('Admin Login','login-role','admin')}</div>` : '';
    const help = role === 'admin' ? 'Use your administrator account.' : role === 'parent' ? 'Use the Parent ID assigned by the coaching team.' : 'Use your existing Student ID and password.';
    const body = role ? form('login', text(role === 'admin' ? 'Administrator username' : role === 'parent' ? 'Parent ID' : 'Student ID', 'id','',`autocomplete="username" ${role === 'admin' ? 'placeholder="admin"' : 'required'}`) + text('Password','password','','type="password" autocomplete="current-password" required'), 'Sign In') : '';
    root().innerHTML = `<div class="portal-login"><div class="login-brand"><a href="/">Debashis Chemistry Classes</a><h1>${pageName()}</h1><p>${role ? help : 'Join your live classes, watch assigned recordings and follow your progress.'}</p></div><div class="login-main">${plain('Close','close')}${choices}${body || '<p>Choose your account type to continue.</p>'}</div></div>`;
  }

  function tabs() {
    if (role === 'admin') return adminTabs.filter(([, ,permission]) => !permission || summary.permissions?.includes(permission));
    if (role === 'parent') return studentTabs.filter(([id]) => ['overview','profile','courses','live','exams','results','attendance','announcements'].includes(id));
    return studentTabs.filter(([id]) => id !== 'ai' || page.aiEnabled);
  }

  function shell(content, title) {
    const person = role === 'admin' ? summary.id : page.profile?.student_name;
    const list = tabs();
    root().innerHTML = `<div class="portal-layout"><aside class="portal-sidebar"><a href="/" class="portal-brand">Debashis Chemistry Classes</a><p>${pageName()}</p><nav aria-label="Portal navigation">${list.map(([id,label]) => `<button type="button" data-action="view" data-id="${id}" ${view === id ? 'aria-current="page"' : ''}>${label}</button>`).join('')}</nav><div class="sidebar-footer">${plain('Log Out','logout')}${plain('Close Portal','close')}</div></aside><main class="portal-main"><div class="portal-top"><div><h1>${xe(title)}</h1><div>${xe(person)}</div></div>${act('Refresh','reload')}</div><div class="portal-content">${content}</div></main></div>`;
  }

  async function open(next = 'class') {
    kind = next; role = next === 'admin' ? 'admin' : next === 'parent' ? 'parent' : undefined;
    token = ''; view = 'overview'; screen = {}; page = {};
    if (!dialog().open) dialog().showModal();
    loginScreen();
    if (role === 'admin' && adminToken) {
      try {
        summary = await call('adminSummary');
        view = new URLSearchParams(location.search).get('google') ? 'recordings' : 'overview';
        await renderView();
      } catch { loginScreen('admin'); }
    }
  }

  function profileRows(p, batch) {
    return [['Name',p.student_name],['Student ID',p.exam_id],['Class',p.class_grade],['School',p.school_name],
      ['Parent or guardian',p.parent_name],['Phone',p.phone],['Email',p.email],['Course',p.course_selected],
      ['Batch',p.batch || p.preferred_batch],['Schedule',batch?.schedule],['Admission reference',p.id],['Application status',p.status],
      ['Date received',p.created_at]];
  }

  function profileList(pairs) {
    return `<dl class="profile-list">${pairs.map(([key,val]) => `<div><dt>${xe(key)}</dt><dd>${xe(noBlank(val))}</dd></div>`).join('')}</dl>`;
  }

  function liveCards(list, canJoin) {
    return cards(list.map(item => {
      const start = Date.parse(item.startAt), end = Date.parse(item.endAt);
      const ready = Date.now() >= start && Date.now() < end;
      return card(item.title, [item.teacher,item.topic,item.batch || item.grade].filter(Boolean).join(' · '),
        [displayTime(item.startAt), 'Ends ' + displayTime(item.endAt), item.description].filter(Boolean).join('\n'),
        canJoin ? `<div data-live-window data-start="${start}" data-end="${end}"><span ${ready ? 'hidden' : ''}>Join opens at the scheduled start.</span><span ${ready ? '' : 'hidden'}>${act('Join Class','join',item.id)}</span></div>` : '');
    }));
  }

  function updateClassWindows() {
    for (const node of root().querySelectorAll('[data-live-window]')) {
      const ended = Date.now() >= Number(node.dataset.end);
      const ready = !ended && Date.now() >= Number(node.dataset.start);
      node.children[0].hidden = ready;
      node.children[0].textContent = ended ? 'Class has ended.' : 'Join opens at the scheduled start.';
      node.children[1].hidden = !ready;
    }
  }

  function resultTable(rows, detail = true) {
    return withAction(['Exam','Score','Accuracy','Correct / Wrong / Blank','Time','Date','Report'], rows.map((r,i) => [
      r.title || r.tag || r.exam_id, `${r.score} / ${r.total}`, accuracy(r) + '%',
      [r.correct,r.wrong,r.blank].join(' / '), fmtDuration(r.time_taken),
      dateStamp(r) ? displayTime(dateStamp(r)) : r.submitted_at, detail ? plain('Download CSV','result',i) : ''
    ]));
  }
  const accuracy = r => r.accuracy ?? (r.correct + r.wrong ? Math.round(100 * r.correct / (r.correct + r.wrong)) : 0);
  function chart(label, rows) {
    return rows.length ? `<section class="chart-panel"><h3>${xe(label)}</h3>${rows.map(([k,n]) =>
      `<div class="chart-row"><span>${xe(k)}</span><meter value="${Math.max(0,Math.min(100,Number(n)||0))}" min="0" max="100">${xe(n)}%</meter><strong>${xe(n)}%</strong></div>`).join('')}</section>` : '';
  }
  function analytics(results, attendance, quizzes = []) {
    const graded = attendance.filter(a => a.status !== 'Excused');
    const pct = graded.length ? Math.round(100 * graded.filter(r => r.status === 'Present').length / graded.length) : null;
    const groups = new Map();
    function add(label, counts) {
      if (!label) return;
      const group = groups.get(label) || { correct: 0, wrong: 0, blank: 0 };
      for (const key of ['correct','wrong','blank']) group[key] += counts[key] || 0;
      groups.set(label, group);
    }
    results.forEach(r => Object.entries(r.topics || {}).forEach(([k,v]) => add(k,v)));
    quizzes.forEach(q => q.breakdown?.forEach(r => add(r.topic,{ [r.outcome]: 1 })));
    const sorted = [...groups.entries()].map(([topic,g]) => [topic,accuracy(g)]).sort((a,b) => a[1] - b[1]);
    const performance = results.filter(r => r.total > 0).sort((a,b) => dateStamp(b).localeCompare(dateStamp(a))).slice(0,12).reverse().map(r => [
      (r.title || r.tag) + (r.submitted_iso ? ' · ' + r.submitted_iso.slice(0,10) : ''), Math.round(100 * r.score / r.total)
    ]);
    const totals = results.reduce((out,r) => out.map((n,i) => n + Number(r[['correct','wrong','blank'][i]] || 0)), [0,0,0]);
    const delta = performance.length > 1 ? performance.at(-1)[1] - performance[0][1] : null;
    return stats([['Attendance',pct == null ? '—' : pct + '%'],['Exams',results.length],['Correct / wrong / blank',totals.join(' / ')],['Score change',delta == null ? '—' : (delta > 0 ? '+' : '') + delta + ' pp']]) +
      (chart('Exam performance over time',performance) || empty('Exam scores will appear after a submission.')) +
      (chart('Chemistry topic accuracy',sorted) || empty('Topic accuracy appears when questions have topic data.')) +
      (sorted.length ? `<p>Review ${xe(sorted.slice(0,3).map(x => x[0]).join(', '))} first.</p>` : '');
  }
  function studentContent() {
    const p = page.profile;
    switch (view) {
      case 'overview': {
        const linked = page.linked?.length > 1 ? form('linked', studentSelect(page.linked,p.exam_id,'Linked student'),'View Student') : '';
        const notices = cards(page.announcements.slice(0,3).map(n => card(n.title,bytesDate(n.updatedAt),n.body)));
        return linked + stats([['Student ID',p.exam_id],['Class',p.class_grade || '—'],['Batch',p.batch || p.preferred_batch || '—'],['Active exams',page.upcoming.length]]) +
          '<h2>Upcoming live classes</h2>' + liveCards(page.live.slice(0,3), role === 'student') +
          '<h2>Announcements</h2>' + notices + '<h2>Academic progress</h2>' + analytics(page.results,page.attendance,page.quizzes.map(q => q.result).filter(Boolean));
      }
      case 'profile': return profileList(profileRows(p,page.batch));
      case 'courses': return cards([card(p.course_selected || 'Course to be confirmed',p.class_grade || '',page.batch?.schedule || p.batch || p.preferred_batch || '', '<a class="btn btn-line" href="/#courses">Explore Courses</a>')]);
      case 'live': return liveCards(page.live,role === 'student');
      case 'recordings': return cards(page.recordings.map(r => card(r.title,[r.topic,r.batch,bytesDate(r.classDate)].filter(Boolean).join(' · '),
        [r.duration ? fmtDuration(r.duration) : '', r.remaining == null ? 'Unlimited views' : r.remaining + ' views remaining', r.expiry ? 'Expires ' + displayTime(r.expiry) : ''].filter(Boolean).join(' · '),
        r.expired ? 'Access expired.' : act(r.remaining === 0 ? 'Resume Playback' : 'Watch','play',r.id)))) + '<div id="portal-video"></div>';
      case 'results': return resultTable(page.results) + '<h2>Performance</h2>' + analytics(page.results,page.attendance,page.quizzes.map(q => q.result).filter(Boolean));
      case 'attendance': return analytics([],page.attendance).split('<section')[0].split('<p class="portal-empty">')[0] +
        table(['Date','Topic','Status'],page.attendance.map(r => [r.day,r.topic,r.status]),{filter:false});
      case 'exams': return cards(page.upcoming.map(r => card(r.title,r.tag,r.duration + ' minutes · ' + r.n + ' questions'))) +
        (role === 'student' ? '<div class="actions">' + act('Open Exam Portal','student-exam') + '</div>' : '');
      case 'announcements': return cards(page.announcements.map(r => card(r.title,bytesDate(r.updatedAt),r.body)));
      case 'doubts': return form('doubt',text('Subject','title','','required maxlength="140"') + area('Question','body'),'Send Question') +
        cards(page.doubts.map(r => card(r.title,bytesDate(r.createdAt),r.body + '\n\n' + (r.reply ? 'Teacher’s reply\n' + r.reply : 'Awaiting a reply.'))));
      case 'ai': return form('ai',area('Ask a chemistry question','question', '',5) + '<p>Check explanations against your class notes. Keep personal information out of your question.</p>','Ask Assistant') + '<div id="ai-answer" class="ai-answer" role="status"></div>';
      case 'quiz': return quizContent();
      default: return empty('Choose a section from the navigation.');
    }
  }

  function groupName(value) { return value.replace(/_/g,' ').replace(/^./,c => c.toUpperCase()); }
  function adminOverview() {
    return stats(Object.entries(summary.stats || {}).map(([k,v]) => [groupName(k),numberText(v)])) +
      '<h2>Recent examination results</h2>' + resultTable(summary.results || []);
  }
  function applicationList() {
    const rows = view === 'students' ? page.rows.filter(r => r.exam_id) : page.rows;
    return `<div class="actions">${act('Export CSV','export-admissions')}</div>` +
      withAction(['Reference','Student','Class','Batch','Status','Student ID','Manage'],rows.map(r => [
        r.id,r.student_name,r.class_grade,r.batch || r.preferred_batch,r.status,r.exam_id,plain('Open','edit',r.id)
      ]),{filter:'Search by name, ID, batch, class or application status'});
  }
  function entryCards(title = 'title', details = row => row.body || row.schedule || '') {
    return cards(page.rows.map(r => card(r[title], r.published === false ? 'Draft' : '', details(r), plain('Edit','edit',r.id))));
  }
  function add(label = 'Add Record') { return '<div class="actions">' + act(label,'edit') + '</div>'; }
  function admissionEdit(r) {
    const statuses = ['New','Pending','Contacted','Approved','Enrolled','Rejected','Closed'];
    const batch = r.batch || r.preferred_batch || '';
    const batches = [...new Set([batch,...page.batches.map(x => x.title)].filter(Boolean))];
    return profileList(profileRows(r)) + '<div class="actions">' + act('Print Application / Receipt','receipt',r.id) + '</div>' +
      form('admission', fields(choice('Status','status',statuses,r.status),choice('Assigned batch','batch',[['','Select a batch'],...batches],batch),
        text('Student ID','exam_id',r.exam_id,r.exam_id ? 'readonly' : 'placeholder="Assign an ID"'),
        text('Set student password','password','','type="password" minlength="6" autocomplete="new-password"'),
        choice('Exam allocation','exam_tag',[['','No paper'],'JEE','NEET'],r.exam_tag)) + area('Admin remarks','remarks',r.remarks)) +
      '<h2>Application history</h2>' + table(['Date','Administrator','Action','Status'],(r.history || []).slice().reverse().map(x => [displayTime(x.at),x.by,x.action,x.status]),{filter:false});
  }

  function audience(r) {
    return fields(choice('Class','grade',[['','Any class'],'Class 10','Class 11','Class 12','Class 12 Passout / Dropper'],r.grade),
      choice('Batch','batch',[['','Any batch'],...new Set([r.batch,...(page.batches || []).map(b => b.title)].filter(Boolean))],r.batch)) +
      area('Student IDs, one per line (optional)','studentIds',(r.studentIds || []).join('\n'),2);
  }
  function editForm(r = {}) {
    switch (view) {
      case 'admissions': case 'students': return admissionEdit(r);
      case 'enquiries': case 'demos': return profileList(Object.entries(r).filter(([k]) => !['form_digest','inbox_source'].includes(k)).map(([k,v]) => [groupName(k),k === 'preferred_at' ? displayTime(v) : v])) +
        form('admin-write',choice('Status','status',['New','Contacted','Closed'],r.status) + area('Remarks','remarks',r.remarks));
      case 'batches': return form('admin-write',fields(text('Batch name','title',r.title,'required'),text('Class','grade',r.grade),text('Schedule','schedule',r.schedule)) + check('Active batch','active',r.active ?? true)) + removeIf(r);
      case 'live': return form('admin-write',fields(text('Class title','title',r.title,'required'),text('Teacher','teacher',r.teacher || 'Dr. Debashis Mondal','required'),
        text('Chapter or topic','topic',r.topic),text('Google Meet link','meet',r.meet,'type="url" required placeholder="https://meet.google.com/abc-defg-hij"'),
        calendar('Starts','startAt',r.startAt),calendar('Ends','endAt',r.endAt)) + area('Description','description',r.description) + audience(r) +
        check('Published','published',r.published) + check('Cancelled','cancelled',r.cancelled));
      case 'attendance': return form('admin-write',fields(studentSelect(page.students,r.sid),text('Attendance date','day',r.day,'type="date" required'),
        choice('Live class, optional','classId',[['','Independent attendance'],...(page.classes || []).map(c => [c.id,c.title + ' · ' + displayTime(c.startAt)])],r.classId),
        text('Chapter or topic','topic',r.topic),choice('Status','status',['Present','Absent','Excused'],r.status)));
      case 'announcements': return form('admin-write',text('Title','title',r.title,'required')+area('Message','body',r.body)+audience(r)+check('Published','published',r.published)) + removeIf(r);
      case 'doubts': return card(r.title,r.name + ' · ' + r.sid,r.body) + form('admin-write',area('Reply','reply',r.reply),'Send Reply');
      case 'people': return form('admin-write',text('Parent ID','id',r.id,r.id ? 'readonly' : 'required autocomplete="off"') +
        text('Set password','password','','type="password" minlength="12" autocomplete="new-password"') +
        area('Linked Student IDs, one per line','studentIds',(r.studentIds || []).join('\n')) + check('Disable account','disabled',r.disabled) +
        '<details><summary>Student directory</summary>' + table(['ID','Name','Class','Batch'],page.students.map(s => [s.sid,s.name,s.grade,s.batch])) + '</details>');
      case 'settings': return form('admin-write',text('Administrator username','id',r.id,r.id ? 'readonly' : 'required autocomplete="off"') +
        text('Set password','password','','type="password" minlength="12" autocomplete="new-password"') +
        ['admissions','classes','exams','people','content','reports','settings'].map(k => check(groupName(k),'perm_' + k,r.permissions?.includes(k))).join('') +
        check('Disable account','disabled',r.disabled));
      case 'quizzes': return form('admin-write',text('Quiz title','title',r.title,'required') + area('Description','description',r.description) +
        fields(calendar('Opens','startAt',r.startAt),calendar('Closes','endAt',r.endAt),text('Time limit (minutes)','minutes',r.minutes ?? 20,'type="number" min="1" max="180" required')) +
        audience(r) + check('Publish quiz','published',r.published) + '<h3>Question bank</h3><p>Enter one line per question in the format Question | A | B | C | D | Correct letter | Topic | Difficulty.</p>' +
        area('Multiple-choice questions','questions',(r.questions || []).map(q => [q.text,...q.options,'ABCD'[q.answer],q.topic,q.difficulty].join(' | ')).join('\n'),9));
      case 'content': return contentEdit(r);
      case 'recordings': return form('recording',choice('Class','classId',[['','Select class'],...page.classes.map(c => [c.id,c.title + ' · ' + displayTime(c.startAt)])],r.classId,true) +
        (!r.id ? text('Google Drive file ID','fileId','','required') : '') + text('Display title','title',r.title) + text('Topic','topic',r.topic) + check('Archive recording','archived',r.archived));
      default: return empty('This record cannot be edited here.');
    }
  }

  function contentEdit(r) {
    const contentType = r.contentType || screen.type || 'achievement';
    const basics = text('Title','title',r.title,'required') + area('Description or quotation','body',r.body,4);
    let options;
    if (contentType === 'course') {
      options = choice('Course page','slug',courseDefaults.map(c => [c.slug,c.title]),r.slug,true) +
        area('Target students','audience',r.audience) + area('Syllabus','syllabus',r.syllabus) +
        area('Teaching approach','approach',r.approach) + area('Batch information','batch',r.batch) +
        area('Examination pattern','pattern',r.pattern) + text('Duration','duration',r.duration) + area('Frequently asked questions','faq',r.faq);
    } else {
      options = fields(text('Student name, optional','person',r.person),text('Year','year',r.year),text('Class or exam category','category',r.category)) +
        check('Permission recorded to publish student identity','consent',r.consent);
    }
    return form('admin-write',`<input type="hidden" name="contentType" value="${xe(contentType)}">` + basics + options +
      check('Publish on website','published',r.published ?? true)) + removeIf(r);
  }
  function removeIf(r) { return r.id ? '<div class="actions">' + plain('Remove record','remove',r.id) + '</div>' : ''; }

  function recordingsAdmin() {
    const g = page.google;
    const callback = new URLSearchParams(location.search).get('google');
    const setup = `<div class="portal-card"><h3>Google Drive and Meet</h3><p>${xe(g.connected ? 'Connected as ' + g.account : g.configured ? 'Connect the account that owns your Meet recordings.' : 'Configure Google OAuth on Netlify to connect Drive.')}</p>${callback === 'error' ? '<p class="portal-status">Google sign-in did not complete. Review the OAuth configuration and try again.</p>' : ''}<div class="actions">${g.configured ? act('Connect Google Drive','google-connect') : ''}${g.connected ? plain('Disconnect','google-disconnect') : ''}</div></div>`;
    const sync = g.connected ? form('sync',choice('Class','classId',[['','Choose a class'],...page.classes.map(c => [c.id,c.title + ' · ' + displayTime(c.startAt)])],'',true) +
      choice('Action','mode',[['sync','Sync recordings'],['status','Check recording setting'],...(g.recordingSettings ? [['enable','Enable auto-recording']] : [])]),'Run') : '';
    const rows = page.rows.map(r => [
      r.title, r.topic, r.batch, bytesDate(r.recordedAt), fmtDuration(r.duration), r.fileId, r.archived ? 'Archived' : 'Manage grants individually',
      `<details class="action-menu"><summary aria-label="Actions for ${xe(r.title)}">•••</summary><div>${plain('Manage Access','grant',r.id)}${plain('View Recording','play',r.id)}${plain('Edit Information','edit',r.id)}${plain('Revoke Access','revoke',r.id)}</div></details>`
    ]);
    return setup + sync + (g.connected ? add('Link Drive Recording') : '') +
      withAction(['Recording','Topic','Batch','Recorded','Duration','Drive file','Access','Actions'],rows,{filter:'Search recordings'}) + '<div id="portal-video"></div>';
  }

  async function accessView(id, revoke = false) {
    const data = await call('recordingGrants',{id});
    const rec = page.rows.find(r => r.id === id);
    screen = { id, grants:data.rows, revoke };
    const selected = data.rows.map(g => g.sid);
    const choices = revoke ? page.students.filter(s => selected.includes(s.sid)) : page.students;
    const options = choices.map(s => `<option value="${xe(s.sid)}" data-grade="${xe(s.grade)}" data-batch="${xe(s.batch)}">${xe(studentLabel(s))}</option>`).join('');
    const browse = fields(text('Find by name or Student ID','studentSearch','','type="search"'),
      choice('Filter class','studentGrade',[['','All classes'],...new Set(choices.map(s => s.grade).filter(Boolean))]),
      choice('Filter batch','studentBatch',[['','All batches'],...new Set(choices.map(s => s.batch).filter(Boolean))])) +
      `<label>Students<select name="students" multiple required size="7">${options}</select><small>Use your device’s multiple-selection controls to choose more than one student.</small></label>`;
    const logs = data.rows.flatMap(g => g.sessions.map(s => [g.sid,displayTime(s.startedAt)]));
    shell('<div class="actions">' + act('Back to Recordings','view','recordings') + '</div><h2>' + xe(rec?.title) + '</h2>' +
      form('grants',browse + (revoke ? '' : fields(text('Maximum total views, blank for unlimited','limit','','type="number" min="1" max="100"'),calendar('Access expires','expiry','',false)) + check('Grant access','active',true)),revoke ? 'Revoke Selected Access' : 'Save Access') +
      '<h2>Current access</h2>' + table(['Student ID','Status','Used','Remaining','Expiry'],data.rows.map(g => [
        g.sid,g.active ? 'Granted' : 'Revoked',g.used,g.limit == null ? 'Unlimited' : Math.max(0,g.limit-g.used),bytesDate(g.expiry)
      ])) + '<h2>Playback history</h2>' + table(['Student ID','Playback began'],logs),revoke ? 'Revoke Recording Access' : 'Manage Recording Access');
  }

  function reports() {
    const match = (r,sid,kind) => {
      const person = page.students.find(s => s.sid === sid);
      const d = dateStamp(r)?.slice(0,10) || '';
      const f = reportSelection;
      return (!f.sid || sid === f.sid) && (!f.grade || person?.grade === f.grade) && (!f.batch || person?.batch === f.batch) &&
        (!f.exam || kind !== 'exam' || r.exam_id === f.exam) && (!f.from || d >= f.from) && (!f.to || d <= f.to);
    };
    const results = page.results.filter(r => match(r,r.student_id,'exam'));
    const attendance = page.attendance.filter(r => match(r,r.sid,'attendance'));
    const quizzes = page.quizzes.filter(r => match(r,r.sid,'quiz'));
    reportRows = reportKind === 'attendance' ? attendance : reportKind === 'quiz' ? quizzes : results;
    const options = (field, all) => [['','All ' + all],...new Set(page.students.map(x => x[field]).filter(Boolean))];
    const filters = form('report-filter',fields(choice('Student','sid',[['','All students'],...page.students.map(s => [s.sid,studentLabel(s)])],reportSelection.sid),
      choice('Class','grade',options('grade','classes'),reportSelection.grade),
      choice('Batch','batch',options('batch','batches'),reportSelection.batch),
      choice('Examination','exam',[['','All examinations'],...new Map(page.results.map(r => [r.exam_id,r.title || r.tag || r.exam_id]))],reportSelection.exam),
      text('From date','from',reportSelection.from,'type="date"'),text('To date','to',reportSelection.to,'type="date"')),'Filter');
    const rows = reportKind === 'attendance' ? table(['Student ID','Date','Topic','Status'],attendance.map(r => [r.sid,r.day,r.topic,r.status])) :
      reportKind === 'quiz' ? table(['Student ID','Quiz','Score','Wrong','Blank','Time'],quizzes.map(r => [r.sid,r.title,r.correct + ' / ' + r.total,r.wrong,r.blank,fmtDuration(r.usedSeconds)])) : resultTable(results);
    return filters + analytics(results,attendance,quizzes) + '<div class="actions">' +
      [['results','Exams'],['attendance','Attendance'],['quiz','Quiz Results']].map(([id,label]) => act(label,'report-kind',id,reportKind === id ? 'current' : '')).join('') +
      act('Export Active Report','export-report') + '</div>' + rows;
  }

  function adminContent() {
    switch(view) {
      case 'overview': return adminOverview();
      case 'admissions': case 'students': return applicationList();
      case 'exams': return card('Exam management','JEE and NEET','Manage exam settings, securely view or download question papers, upload answer keys and export results or activity reports.',act('Open Exam Admin','exam-admin'));
      case 'batches': return add('Create Batch') + entryCards();
      case 'live': return add('Schedule Class') + entryCards('title',r => [r.cancelled ? 'Cancelled' : r.published ? 'Published' : 'Draft',r.topic,displayTime(r.startAt),r.batch,r.grade].filter(Boolean).join(' · '));
      case 'recordings': return recordingsAdmin();
      case 'attendance': return add('Record Attendance') + withAction(['Student ID','Date','Topic','Status','Manage'],page.rows.map(r => [r.sid,r.day,r.topic,r.status,plain('Edit','edit',r.id)]));
      case 'announcements': return add('Create Announcement') + entryCards();
      case 'quizzes': return add('Create Quiz') + entryCards('title',r => displayTime(r.startAt) + ' · ' + r.questions.length + ' questions');
      case 'doubts': return entryCards('title',r => r.name + (r.reply ? ' · Replied' : ' · Awaiting reply') + '\n' + r.body);
      case 'enquiries': case 'demos': return withAction(['Reference','Name','Phone','Course','Preferred time','Status','Manage'],page.rows.map(r =>
        [r.id,r.name,r.phone,r.course_selected,bytesDate(r.preferred_at),r.status,plain('Open','edit',r.id)]));
      case 'people': return add('Create Parent Account') + withAction(['Parent ID','Linked students','Status','Manage'],
        page.rows.map(r => [r.id,r.studentIds.join(', '),r.disabled ? 'Disabled' : 'Active',plain('Edit','edit',r.id)]));
      case 'content': return '<div class="actions">' + act('Add Achievement','content-type','achievement') + act('Add Testimonial','content-type','testimonial') + '</div>' +
        '<h2>Course pages</h2>' + cards(courseDefaults.map(r => card(r.title,'Course page','',plain('Edit','edit-course',r.slug)))) +
        '<h2>Achievements and testimonials</h2>' + cards(page.rows.filter(r => r.contentType !== 'course').map(r => card(r.title,r.contentType + (r.published ? ' · Published' : ' · Draft'),r.body,plain('Edit','edit',r.id))));
      case 'reports': return reports();
      case 'settings': return (page.owner ? add('Add Administrator') + withAction(['Username','Permissions','Status','Manage'],page.rows.map(r =>
        [r.id,r.permissions?.join(', '),r.disabled ? 'Disabled' : 'Active',r.owner ? 'Primary account' : plain('Edit','edit',r.id)])) : '') +
        '<h2>Recent audit events</h2>' + table(['Time','Actor','Action','Record'],page.audit.map(a => [displayTime(a.at),a.actor,a.action,a.target]));
      case 'password': return form('password',text('Current password','current','','type="password" autocomplete="current-password" required') +
        text('New password','next','','type="password" autocomplete="new-password" minlength="12" required'),'Change Password');
      default: return empty('Choose a section from the navigation.');
    }
  }

  function quizContent() {
    return cards(page.quizzes.map(q => {
      const t = Date.now(), done = t >= Date.parse(q.endAt), open = t >= Date.parse(q.startAt) && !done;
      const label = q.result ? `Score ${q.result.correct} of ${q.result.total}` : open ? 'Open now' : done ? 'Closed' : 'Scheduled';
      return card(q.title,label,[q.description,displayTime(q.startAt),q.count + ' questions · ' + q.minutes + ' minutes'].filter(Boolean).join('\n'),
        !q.result && open ? act('Start or Resume','quiz-start',q.id) : done ? act('Leaderboard','leaderboard',q.id) : '');
    })) + '<div id="quiz-panel"></div>';
  }

  function quizDraftKey(q) { return 'dcc-quiz:' + page.profile.exam_id + ':' + q.id; }
  function stopQuiz() { clearInterval(quizTimer); activeQuiz = null; }
  async function startQuiz(id) {
    const q = page.quizzes.find(x => x.id === id);
    const r = await call('quizStart',{id});
    if (r.result) { showToast('Quiz completed', r.result.correct + ' of ' + r.result.total); await renderView(); return; }
    clearInterval(quizTimer);
    activeQuiz = { ...q, ...r, id, key: quizDraftKey(q), sending: false, retry: 0, localEnd: Date.now() + r.remaining };
    try {
      const saved = JSON.parse(safeStore('localStorage', activeQuiz.key) || 'null');
      if (saved?.revision > activeQuiz.revision) Object.assign(activeQuiz,saved);
    } catch {}
    showQuiz();
  }

  function showQuiz() {
    const q = activeQuiz;
    if (!q || !X('quiz-panel')) return;
    X('quiz-panel').innerHTML = `<section class="quiz-box"><div class="portal-top"><h2>${xe(q.title)}</h2><output id="quiz-timer" aria-label="Time remaining"></output></div>
      ${form('quiz',q.questions.map((question,i) => `<fieldset><legend>${i + 1}. ${xe(question.text)}</legend>${question.options.map((o,j) =>
        `<label class="check-field"><input type="radio" name="q${i}" value="${j}" ${q.answers[i] === j ? 'checked' : ''}> ${xe(o)}</label>`).join('')}</fieldset>`).join(''),'Submit Quiz')}</section>`;
    X('quiz-panel').scrollIntoView({block:'start'});
    function tick() {
      if (activeQuiz !== q || !X('quiz-timer')) return;
      const seconds = Math.max(0,Math.ceil((q.localEnd - Date.now()) / 1000));
      X('quiz-timer').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
      if (!seconds && Date.now() >= q.retry && !q.sending) submitQuiz(true).catch(error => { q.retry = Date.now() + 4000; changeStatus(X('quiz-panel'),error.message); });
    }
    quizTimer = setInterval(tick, 400);
    tick();
  }

  async function submitQuiz(auto = false) {
    const q = activeQuiz;
    if (!q || q.sending || (!auto && !confirm('Submit this quiz now?'))) return;
    q.sending = true;
    try {
      const { result } = await call('quizSubmit',{id:q.id,answers:q.answers,revision:q.revision});
      safeStore('localStorage',q.key,null);
      stopQuiz();
      showToast('Quiz submitted', result.correct + ' correct of ' + result.total + ' questions');
      await renderView();
    } finally { q.sending = false; }
  }

  async function saveQuiz(control) {
    const q = activeQuiz;
    if (!q || q.sending || Date.now() > q.localEnd) return;
    q.answers[Number(control.name.slice(1))] = Number(control.value);
    q.revision = Math.max(Date.now(),q.revision + 1);
    safeStore('localStorage',q.key,JSON.stringify({answers:q.answers,revision:q.revision}));
    try {
      const reply = await call('quizSave',{id:q.id,answers:q.answers,revision:q.revision});
      if (reply.result && activeQuiz === q) {
        safeStore('localStorage',q.key,null); stopQuiz(); showToast('Quiz completed', reply.result.correct + ' of ' + reply.result.total);
        await renderView();
      }
    } catch { changeStatus(X('quiz-panel'),'Connection interrupted. Answers are saved on this device.'); }
  }

  async function renderView() {
    const stamp = ++loadVersion;
    const label = tabs().find(([id]) => id === view)?.[1] || pageName();
    shell('<div class="skeleton" role="status" aria-label="Loading"><span></span><span></span><span></span></div>',label);
    if (role === 'admin') {
      if (view === 'overview') summary = await call('adminSummary');
      if (!['overview','exams','password'].includes(view)) {
        const section = view === 'students' ? 'admissions' : view;
        page = await call('adminDirectory',{section});
      }
      if (view === 'content' && !courseDefaults.length) {
        const response = await fetch('/assets/courses.json');
        courseDefaults = await response.json();
      }
      if (stamp === loadVersion && dialog().open) shell(adminContent(),label);
      return;
    }
    page = await call('dashboard',{sid:screen.sid});
    if (stamp === loadVersion && dialog().open) {
      shell(studentContent(),label);
      if (view === 'quiz' && activeQuiz) { clearInterval(quizTimer); showQuiz(); }
    }
  }

  function edit(record, title) {
    const section = view;
    screen = { ...screen, record };
    shell('<div class="actions">' + act('Back','view',section) + '</div>' + editForm(record),title || (record.id ? 'Edit Record' : 'Create Record'));
  }

  function changeStatus(target, message) {
    const node = target?.querySelector('[data-status]');
    if (node) node.textContent = message;
    else if (message) showToast('Portal',message,true);
  }

  async function busy(target, task) {
    const button = target.matches('button') ? target : target.querySelector('button[type="submit"]');
    const label = button?.textContent;
    if (button?.disabled) return;
    if (button) { button.disabled = true; button.textContent = 'Working…'; }
    changeStatus(target,'');
    try { await task(); } catch (error) {
      changeStatus(target,error.message);
      if (error.status === 401 && !target.matches('[data-form="login"]')) loginScreen(role);
    } finally {
      if (button) { button.disabled = false; button.textContent = label; }
    }
  }

  function exportObjects(name, rows, keys) {
    if (!rows.length) { showToast('Nothing to export','The current selection has no records.'); return; }
    const columns = keys || [...new Set(rows.flatMap(Object.keys))];
    downloadBlob(name + '.csv',csvRows([columns,...rows.map(row => columns.map(k => row[k]))]));
  }

  function receipt(record) {
    const pop = window.open('', '_blank');
    if (!pop) throw new Error('Allow pop-ups to print the admission receipt.');
    pop.opener = null;
    pop.document.title = 'Debashis Chemistry Classes · Admission ' + record.id;
    const main = pop.document.createElement('main');
    main.style.cssText = 'font-family:system-ui;margin:3rem;max-width:44rem';
    main.innerHTML = '<h1>Debashis Chemistry Classes</h1><h2>Admission application receipt</h2>' +
      '<p>This receipt acknowledges the application. Contact +91 98365 30792 for status or payment confirmation.</p>' + profileList(profileRows(record));
    pop.document.body.append(main);
    pop.focus(); pop.print();
  }

  async function handleAction(button) {
    const {action,id} = button.dataset;
    switch (action) {
      case 'login-role': loginScreen(id); break;
      case 'close':
        stopQuiz(); dialog().close();
        if (routeKind[location.pathname.replace(/\/$/,'')]) history.replaceState({},'', '/');
        break;
      case 'logout':
        stopQuiz(); token = ''; if (role === 'admin') setAdminToken(); loginScreen(role); break;
      case 'view':
        view = id; screen = {sid:screen.sid}; await renderView(); break;
      case 'reload': await renderView(); break;
      case 'edit': {
        const record = id ? page.rows.find(r => String(r.id) === id) : {};
        if (!record) throw new Error('The selected record is unavailable.');
        edit(record, record.student_name || record.title || '');
        break;
      }
      case 'content-type': screen.type = id; edit({},'New ' + id); break;
      case 'edit-course': {
        const fallback = courseDefaults.find(r => r.slug === id);
        const saved = page.rows.find(r => r.id === id && r.contentType === 'course');
        edit({ ...fallback, contentType: 'course', ...saved },'Edit Course');
        break;
      }
      case 'remove':
        if (confirm('Remove this record?')) { await call('adminRemove',{section:view,id}); await renderView(); }
        break;
      case 'receipt': receipt(screen.record); break;
      case 'export-admissions':
        exportObjects('dcc-admissions',page.rows.filter(r => view !== 'students' || r.exam_id),
          ['id','student_name','parent_name','class_grade','school_name','phone','email','course_selected','preferred_batch','batch','status','remarks','exam_id','exam_tag','created_at']);
        break;
      case 'result': {
        const rows = role !== 'admin' ? page.results : view === 'overview' ? summary.results : reportRows;
        exportObjects('dcc-result',[rows[Number(id)]].filter(Boolean)); break;
      }
      case 'exam-admin': await openExamAdmin(); break;
      case 'student-exam': dialog().close(); openExamPortal(); showExamView('slogin'); break;
      case 'grant': await accessView(id); break;
      case 'revoke': await accessView(id,true); break;
      case 'play': {
        const {url} = await call('recordingPrepare',{id});
        const frame = X('portal-video');
        frame.innerHTML = '<div class="portal-card"><h3>Class Recording</h3><video controls playsinline preload="none" controlslist="nodownload" disablepictureinpicture></video><p role="status">Press play to start this viewing session.</p></div>';
        const video = frame.querySelector('video');
        video.src = url;
        video.addEventListener('play',() => { frame.querySelector('p').textContent = ''; },{once:true});
        video.addEventListener('error',() => { frame.querySelector('p').textContent = 'Playback is unavailable. Refresh your access or ask the coaching team to check the recording.'; });
        frame.scrollIntoView({block:'start'});
        break;
      }
      case 'join': {
        const popup = window.open('', '_blank');
        if (popup) popup.opener = null;
        try { const result = await call('joinClass',{id}); if (popup) popup.location.href = result.url; else location.assign(result.url); }
        catch (error) { popup?.close(); throw error; }
        break;
      }
      case 'google-connect': location.assign((await call('googleConnect')).url); break;
      case 'google-disconnect':
        if (confirm('Disconnect the Google account from this portal?')) { await call('googleDisconnect'); await renderView(); }
        break;
      case 'report-kind': reportKind = id; shell(reports(),'Analytics & Exports'); break;
      case 'export-report': exportObjects('dcc-' + reportKind,reportRows); break;
      case 'quiz-start': await startQuiz(id); break;
      case 'leaderboard': {
        const data = await call('quizLeaderboard',{id});
        X('quiz-panel').innerHTML = '<h2>Leaderboard</h2>' + table(['Rank','Participant','Score','Time'],data.rows.map(r => [r.rank,r.name,r.score + ' / ' + r.total,r.seconds + ' s']),{filter:false});
        X('quiz-panel').scrollIntoView({block:'start'});
        break;
      }
    }
  }

  function quizQuestions(raw) {
    return textLines(raw).map(line => {
      const [question,a,b,c,d,answer,topic,difficulty] = line.split('|').map(x => x.trim());
      return {text:question,options:[a,b,c,d],answer:answer && answer.length === 1 ? 'ABCD'.indexOf(answer.toUpperCase()) : -1,topic,difficulty};
    });
  }

  async function finishForm(form) {
    const values = formData(form);
    const record = screen.record || {};
    const kind = form.dataset.form;
    switch (kind) {
      case 'login': {
        if (role === 'admin') {
          const reply = await api('adminLogin',{username:values.id,password:values.password});
          setAdminToken(reply.token); summary = await call('adminSummary');
        } else {
          token = (await api(role === 'parent' ? 'parentLogin' : 'portalStudentLogin',{id:values.id,pw:values.password})).token;
        }
        view = 'overview'; await renderView(); return;
      }
      case 'admission':
        if (!values.exam_id) delete values.exam_id;
        await call('updateAdmission',{id:record.id,fields:values}); break;
      case 'admin-write': {
        const output = { ...values };
        for (const input of form.querySelectorAll('input[type=checkbox]')) output[input.name] = input.checked;
        for (const field of ['startAt','endAt']) if (output[field]) output[field] = indiaTime(output[field]);
        if ('studentIds' in output) output.studentIds = textLines(output.studentIds);
        if ('questions' in output) output.questions = quizQuestions(output.questions);
        if (view === 'settings') output.permissions = Object.keys(output).filter(k => k.startsWith('perm_') && output[k]).map(k => k.slice(5));
        await call('adminWrite',{section:view,record:{...output,id:record.id || output.id,updatedAt:record.updatedAt}});
        break;
      }
      case 'recording':
        await call('saveRecording',{record:{...values,id:record.id,updatedAt:record.updatedAt,archived:form.elements.archived.checked}});
        break;
      case 'grants': {
        const students = [...form.elements.students.selectedOptions].map(option => option.value);
        if ((screen.revoke || !form.elements.active?.checked) && !confirm('Revoke access for the selected students?')) return;
        await call('recordingGrant',{id:screen.id,studentIds:students,active:!screen.revoke && form.elements.active.checked,
          limit:values.limit,expiry:values.expiry ? indiaTime(values.expiry) : null});
        await accessView(screen.id,screen.revoke); showToast('Access updated','The selected grants were saved.'); return;
      }
      case 'sync':
        if (values.mode === 'sync') {
          const r = await call('syncRecordings',{id:values.classId});
          await renderView();
          showToast('Recording sync',r.count + ' added, ' + r.found + ' available. ' + (r.warnings.length ? r.warnings.join(' ') : ''));
        } else {
          if (values.mode === 'enable' && !confirm('Turn on auto-recording for this Meet space if Google allows it?')) return;
          const r = await call('driveSettings',{id:values.classId,enable:values.mode === 'enable'});
          changeStatus(form,'Meet recording setting: ' + r.state + '. Google Workspace, host privileges and organization policies determine whether recording starts.');
        }
        return;
      case 'report-filter': reportSelection = values; shell(reports(),'Analytics & Exports'); return;
      case 'password':
        setAdminToken((await call('adminChangePassword',values)).token); break;
      case 'linked': screen.sid = values.sid; await renderView(); return;
      case 'doubt': await call('doubt',values); break;
      case 'ai': {
        X('ai-answer').textContent = 'Preparing an explanation…';
        try { X('ai-answer').textContent = (await call('assistant',values)).answer; }
        catch (error) { X('ai-answer').textContent = ''; throw error; }
        return;
      }
      case 'quiz': await submitQuiz(false); return;
      default: return;
    }
    showToast('Saved','The record was saved to shared storage.'); await renderView();
  }

  function browseStudents(form) {
    const search = form.elements.studentSearch.value.toLowerCase();
    const grade = form.elements.studentGrade.value, batch = form.elements.studentBatch.value;
    for (const option of form.elements.students.options) {
      const match = option.textContent.toLowerCase().includes(search) && (!grade || option.dataset.grade === grade) && (!batch || option.dataset.batch === batch);
      option.hidden = !match && !option.selected;
    }
  }

  document.addEventListener('DOMContentLoaded',() => {
    if (!dialog()) return;
    root().addEventListener('click',event => {
      const button = event.target.closest('button[data-action]');
      if (button) busy(button, () => handleAction(button));
    });
    root().addEventListener('submit',event => {
      if (!event.target.dataset.form) return;
      event.preventDefault(); busy(event.target, () => finishForm(event.target));
    });
    root().addEventListener('input',event => {
      const node = event.target;
      if (node.matches('[data-filter]')) {
        for (const row of node.closest('.table-group').querySelectorAll('tbody tr')) row.hidden = !row.textContent.toLowerCase().includes(node.value.toLowerCase());
      }
      if (node.name === 'studentSearch') browseStudents(node.form);
    });
    root().addEventListener('change',event => {
      const control = event.target;
      if (['studentGrade','studentBatch','students'].includes(control.name)) browseStudents(control.form);
      if (control.form?.dataset.form === 'quiz') saveQuiz(control);
    });
    dialog().addEventListener('cancel',() => { stopQuiz(); if (routeKind[location.pathname.replace(/\/$/,'')]) history.replaceState({},'', '/'); });
    const route = routeKind[location.pathname.replace(/\/$/,'')];
    const param = new URLSearchParams(location.search).get('portal');
    const selected = route || (['admin','class','parent'].includes(param) ? param : null);
    if (selected) open(selected);
    setInterval(updateClassWindows, 1000);
  });
})();
