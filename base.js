'use strict';

const X = id => document.getElementById(id);
const xe = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const safeStore = (area, key, value) => {
  try {
    const store = window[area];
    if (value === undefined) return store.getItem(key);
    if (value === null) return store.removeItem(key);
    store.setItem(key, value);
  } catch { return null; }
};
const appTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const displayTime = value => value && Number.isFinite(Date.parse(value)) ? appTime.format(new Date(value)) + ' IST' : (value || '—');
const indiaTime = value => value ? new Date(value + '+05:30').toISOString() : '';
const indiaInput = value => value ? new Date(Date.parse(value) + 330 * 60_000).toISOString().slice(0, 16) : '';
const refreshIcons = target => window.lucide?.createIcons({ root: target || document });
let adminToken = safeStore('sessionStorage', 'dcc_admin_session_v2') || '';
function setAdminToken(token = '') {
  adminToken = token;
  safeStore('sessionStorage', 'dcc_admin_session_v2', token || null);
}

async function api(action, body = {}, options = {}) {
  let response;
  try {
    response = await fetch('/.netlify/functions/api', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...body }), keepalive: options.keepalive
    });
  } catch {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.error || 'The server could not complete the request.');
    error.status = response.status;
    if (error.status === 401 && body.token && body.token === adminToken) setAdminToken();
    throw error;
  }
  return value;
}

let toastTimer;
function showToast(title, message, error = false) {
  if (!X('toast')) return;
  const topLayer = document.fullscreenElement || [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
  if (X('toast').parentElement !== topLayer) topLayer.append(X('toast'));
  X('toast-title').textContent = title;
  X('toast-msg').textContent = message;
  X('toast-icon').innerHTML = `<i data-lucide="${error ? 'circle-alert' : 'circle-check'}"></i>`;
  X('toast').classList.remove('hidden');
  refreshIcons(X('toast'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => X('toast')?.classList.add('hidden'), 5000);
}

function downloadBlob(name, value, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([value], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function csvRows(rows) {
  const cell = value => {
    let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return rows.map(row => row.map(cell).join(',')).join('\r\n');
}

function showLegacyModal(name, visible) {
  const modal = X(name + '-modal');
  modal?.classList.toggle('hidden', !visible);
  if (visible) requestAnimationFrame(() => modal?.querySelector('input, button')?.focus());
}

function openAdmissionModal(course) {
  if (course) {
    const select = X('adm-course');
    if (![...select.options].some(o => o.value === course)) select.add(new Option(course, course));
    select.value = course;
  }
  showLegacyModal('admission', true);
}
function closeAdmissionModal() { showLegacyModal('admission', false); }
function openEnquiryModal() { showLegacyModal('enquiry', true); }
function closeEnquiryModal() { showLegacyModal('enquiry', false); }
function openDemo() { X('demo-dialog')?.showModal(); }

async function submitPublic(event, kind, record) {
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button?.disabled) return;
  const current = button?.textContent;
  if (button) { button.disabled = true; button.textContent = 'Sending…'; }
  try {
    const r = await api('form', { kind, record });
    form.reset();
    if (kind === 'admissions') closeAdmissionModal();
    if (kind === 'enquiries') closeEnquiryModal();
    if (kind === 'demos') X('demo-dialog').close();
    showToast('Request received', r.id ? 'Reference ' + r.id + '. The coaching team will contact you.' : 'The coaching team will contact you.');
  } catch (error) {
    showToast('Could not send', error.message, true);
    const status = form.querySelector('[data-status]');
    if (status) status.textContent = error.message;
  } finally {
    if (button) { button.disabled = false; button.textContent = current; }
  }
}

function handleAdmissionSubmit(event) {
  event.preventDefault();
  const value = key => X('adm-' + key).value;
  return submitPublic(event, 'admissions', {
    student_name: value('student-name'), parent_name: value('parent-name'), class_grade: value('class-grade'),
    school_name: value('school'), phone: value('phone'), email: value('email'),
    course_selected: value('course'), preferred_batch: value('batch'), notes: value('notes')
  });
}

function handleEnquirySubmit(event) {
  event.preventDefault();
  const value = key => X('enq-' + key).value;
  return submitPublic(event, 'enquiries', {
    name: value('name'), phone: value('phone'), course_selected: value('course'), message: value('message')
  });
}

function setPublicContent(rows) {
  for (const [id, type] of [['achievement-list','achievement'], ['testimonial-list','testimonial']]) {
    const node = X(id);
    const list = rows.filter(r => r.contentType === type).sort((a,b) => (b.year || '').localeCompare(a.year || ''));
    if (!node || !list.length) continue;
    node.innerHTML = list.map(r => `<article class="public-card"><small>${xe([r.category,r.year].filter(Boolean).join(' · '))}</small><h3>${xe(r.title)}</h3><p>${xe(r.body)}</p>${r.person ? '<p><strong>' + xe(r.person) + '</strong></p>' : ''}</article>`).join('');
  }
  document.querySelectorAll('[data-course-slug]').forEach(card => {
    const item = rows.find(r => r.contentType === 'course' && r.slug === card.dataset.courseSlug);
    if (item) {
      card.querySelector('h3').textContent = item.title;
      card.querySelector('p').textContent = item.body;
    }
  });
}

function enhanceMotion() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('entered');
      observer.unobserve(entry.target);
      if (entry.target.id === 'mentor-years') {
        const started = performance.now();
        function tick(now) {
          const ratio = Math.min(1, (now - started) / 850);
          entry.target.textContent = Math.round(15 * (1 - (1 - ratio) ** 3));
          if (ratio < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      }
    }
  }, { threshold: 0.13 });
  document.querySelectorAll('#courses h2, #courses .course-card, #about .relative, #about h2, #contact h2, #contact iframe, .demo-band .wrap, .public-band h2, #results .text-center, #mentor-years').forEach((node, idx) => {
    node.classList.add('reveal', ['reveal-up','reveal-left','reveal-right'][idx % 3]);
    node.style.setProperty('--reveal-delay', (idx % 4) * 65 + 'ms');
    observer.observe(node);
  });
  const sectionObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      document.querySelectorAll('.desktop-nav a[href^="#"]').forEach(a => {
        if (a.hash === '#' + entry.target.id) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
    }
  }, { rootMargin: '-20% 0px -55% 0px' });
  document.querySelectorAll('#public-site section[id]').forEach(section => sectionObserver.observe(section));
  let frame = false;
  function onScroll() {
    if (frame) return;
    frame = true;
    requestAnimationFrame(() => {
      const top = scrollY;
      X('site-header')?.classList.toggle('scrolled', top > 24);
      if (top < 750) document.querySelector('.hero-art')?.style.setProperty('--parallax', Math.round(Math.min(32, top * 0.055)) + 'px');
      frame = false;
    });
  }
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

document.addEventListener('DOMContentLoaded', () => {
  refreshIcons();
  if (X('year')) X('year').textContent = new Date().getFullYear();
  const menu = X('mobile-menu'), button = X('mobile-menu-btn');
  if (menu && button) {
    const set = visible => {
      menu.classList.toggle('hidden', !visible);
      button.setAttribute('aria-expanded', String(visible));
    };
    button.addEventListener('click', () => set(menu.classList.contains('hidden')));
    document.addEventListener('click', event => {
      if (event.target.closest('#mobile-menu a, #mobile-menu button') || (!menu.contains(event.target) && !button.contains(event.target))) set(false);
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !menu.classList.contains('hidden')) { set(false); button.focus(); } });
  }
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => X(button.dataset.close).close()));
  const years = new Date();
  const year = years.getMonth() >= 10 ? years.getFullYear() + 1 : years.getFullYear();
  document.querySelectorAll('[data-adm-session]').forEach(node => { node.textContent = year + '-' + String(year + 1).slice(2); });
  const demo = X('demo-form');
  if (demo) {
    fetch('/assets/courses.json').then(r => r.json()).then(items => {
      const select = demo.querySelector('[data-course-select]');
      select.replaceChildren(new Option('Select course', ''), ...items.map(x => new Option(x.title, x.title)));
    }).catch(() => {
      const select = demo.querySelector('[data-course-select]');
      for (const title of ['Class 11 Chemistry','Class 12 Chemistry','JEE Main Chemistry','JEE Advanced Chemistry','NEET UG Chemistry']) select.add(new Option(title, title));
    });
    demo.addEventListener('submit', event => {
      event.preventDefault();
      const record = Object.fromEntries(new FormData(demo));
      if (record.preferred_at) record.preferred_at = indiaTime(record.preferred_at);
      submitPublic(event, 'demos', record);
    });
  }
  const params = new URLSearchParams(location.search);
  if (params.get('admission')) openAdmissionModal(params.get('course'));
  if (params.get('demo')) openDemo();
  if (X('public-site')) enhanceMotion();
});
