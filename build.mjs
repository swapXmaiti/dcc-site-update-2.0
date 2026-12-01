import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'dist');
const canonical = (process.env.SITE_URL || 'https://debasishchemistryclasses.netlify.app').replace(/\/$/, '');
const origin = new URL(canonical);
if (origin.href !== canonical + '/' || origin.protocol !== 'https:') throw new Error('SITE_URL must be an HTTPS site origin.');

const clean = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const courses = JSON.parse(await readFile(path.join(root,'content/courses.json'),'utf8'));
const paths = ['/'];
const centres = [
  { slug:'garia', name:'Garia', address:'F97J+37J, Garia Station Rd, Garia Place, Garia, Rajpur Sonarpur, West Bengal 700084', neighbourhood:'Garia Station Road' },
  { slug:'sonarpur', name:'Sonarpur', address:'CCRG+XMR, Sonarpur Bazaar, Mondal Para, Rajpur Sonarpur, West Bengal 700150', neighbourhood:'Sonarpur Bazaar' }
];

await rm(output,{recursive:true,force:true});
await cp(path.join(root,'public'),output,{recursive:true});
const index = path.join(output,'index.html');
const home = await readFile(index,'utf8');
await writeFile(index,home.replaceAll('https://debasishchemistryclasses.netlify.app',canonical));
const assets = path.join(output,'assets');
await writeFile(path.join(assets,'courses.json'),JSON.stringify(courses));
const lucide = path.join(path.dirname(require.resolve('lucide/package.json')), 'dist/umd/lucide.min.js');
await copyFile(lucide,path.join(assets,'lucide.min.js'));
for (const name of ['pdf.min.mjs','pdf.worker.min.mjs']) {
  await copyFile(require.resolve('pdfjs-dist/legacy/build/' + name),path.join(assets,name));
}
const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
for (const dir of ['cmaps','standard_fonts','wasm']) await cp(path.join(pdfRoot,dir),path.join(assets,'pdf',dir),{recursive:true});

const tailwind = spawnSync(process.execPath,[require.resolve('tailwindcss/lib/cli.js'),'-c',path.join(root,'tailwind.config.cjs'),'-i',path.join(root,'styles.css'),'-o',path.join(assets,'tailwind.css'),'--minify'],{cwd:root,stdio:'inherit'});
if (tailwind.status !== 0) throw new Error('Tailwind build failed.');

function layout(title, description, route, content, script = '') {
  return `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${clean(title)} | Debashis Chemistry Classes</title><meta name="description" content="${clean(description)}"><meta property="og:type" content="website"><meta property="og:title" content="${clean(title)}"><meta property="og:description" content="${clean(description)}"><meta property="og:url" content="${clean(canonical + route)}"><link rel="canonical" href="${clean(canonical + route)}"><link rel="stylesheet" href="/assets/tailwind.css"><link rel="stylesheet" href="/assets/site.css">${script}</head><body><header class="site-header"><div class="wrap header-inner"><a class="brand" href="/"><span><strong>Debashis Chemistry Classes</strong><small>Excellence in Chemistry Education</small></span></a><a class="btn btn-line" href="/#courses">Courses</a><a class="btn" href="/class-portal">Class Portal</a></div></header><main class="course-landing">${content}</main><footer class="inner-footer"><div class="wrap"><a href="/">Home</a><a href="/#about">Meet your mentor</a><a href="/centres/garia/">Garia Centre</a><a href="/centres/sonarpur/">Sonarpur Centre</a><a href="tel:+919836530792">+91 98365 30792</a></div></footer></body></html>`;
}

const detailFields = { audience:'Who the course is for', syllabus:'Syllabus', approach:'Teaching approach', batch:'Batch information', pattern:'Examination pattern', duration:'Duration', faq:'Frequently asked questions' };
for (const c of courses) {
  const route = `/courses/${c.slug}/`;
  const content = `<section class="course-hero"><div class="wrap" data-slug="${clean(c.slug)}"><p class="eyebrow">Chemistry coaching in Kolkata</p><h1 data-course="title">${clean(c.title)}</h1><p data-course="body">${clean(c.body)}</p><div class="actions"><a class="btn btn-light" href="/?admission=1&amp;course=${encodeURIComponent(c.title)}">Apply for Admission</a><a class="btn btn-ghost" href="/?demo=1">Book a Free Demo</a></div></div></section><div class="wrap course-body">${Object.entries(detailFields).map(([key,label]) => `<article><h2>${label}</h2><p data-course="${key}">${clean(c[key])}</p></article>`).join('')}</div>`;
  const folder = path.join(output,route.slice(1));
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'index.html'),layout(c.title + ' Coaching in Kolkata',c.body,route,content,'<script src="/assets/course-page.js" defer></script>'));
  paths.push(route);
}
for (const centre of centres) {
  const route = `/centres/${centre.slug}/`;
  const title = `Chemistry Coaching in ${centre.name}`;
  const desc = `Find Class 11, Class 12, JEE and NEET chemistry coaching with Dr. Debashis Mondal near ${centre.neighbourhood}.`;
  const map = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(centre.address);
  const content = `<section class="course-hero"><div class="wrap"><p class="eyebrow">Coaching centre</p><h1>${title}</h1><p>${desc}</p><div class="actions"><a class="btn btn-light" href="${clean(map)}" target="_blank" rel="noopener noreferrer">Get Directions</a><a class="btn btn-ghost" href="tel:+919836530792">Call the Centre</a></div></div></section><div class="wrap course-body"><article><h2>Address</h2><p>${clean(centre.address)}</p></article><article><h2>Courses</h2><ul>${courses.map(c => `<li><a href="/courses/${c.slug}/">${clean(c.title)}</a></li>`).join('')}</ul></article><article><h2>Admission and batch enquiries</h2><p>Ask the centre about the current timetable and seats.</p><a href="https://wa.me/919836530792">Message on WhatsApp</a></article></div>`;
  const folder = path.join(output,route.slice(1));
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'index.html'),layout(title,desc,route,content));
  paths.push(route);
}
for (const [slug,label] of [['class-portal','Class Portal'],['parent-portal','Parent Portal'],['admin','Administration'],['exam-portal','Exam Portal']]) {
  const folder = path.join(output,slug);
  await mkdir(folder,{recursive:true});
  const page = home.replace('<meta charset="utf-8">','<meta charset="utf-8"><meta name="robots" content="noindex,nofollow">')
    .replace(/<title>.*?<\/title>/,`<title>${label} | Debashis Chemistry Classes</title>`)
    .replace('href="https://debasishchemistryclasses.netlify.app/"',`href="${clean(canonical + '/' + slug + '/')}"`)
    .replaceAll('https://debasishchemistryclasses.netlify.app', canonical);
  await writeFile(path.join(folder,'index.html'),page);
}
await writeFile(path.join(output,'robots.txt'),`User-agent: *\nDisallow: /admin\nDisallow: /class-portal\nDisallow: /parent-portal\nDisallow: /exam-portal\nDisallow: /.netlify/\nSitemap: ${canonical}/sitemap.xml\n`);
await writeFile(path.join(output,'sitemap.xml'),`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p => `<url><loc>${clean(canonical + p)}</loc></url>`).join('')}</urlset>\n`);
console.log(`Built ${paths.length} public pages and four private entry routes.`);
