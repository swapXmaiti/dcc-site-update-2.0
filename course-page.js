'use strict';

(async () => {
  const page = document.querySelector('[data-slug]');
  try {
    const response = await fetch('/.netlify/functions/api',{
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({action:'publicContent'})
    });
    if (!response.ok) return;
    const { rows } = await response.json();
    const item = rows.find(r => r.contentType === 'course' && r.slug === page.dataset.slug);
    if (!item) return;
    for (const field of document.querySelectorAll('[data-course]')) {
      if (item[field.dataset.course] !== undefined) field.textContent = item[field.dataset.course];
    }
    const apply = page.querySelector('a[href*="admission=1"]');
    apply.href = '/?admission=1&course=' + encodeURIComponent(item.title);
  } catch { /* Static course information remains available. */ }
})();
