import { makeCode, checkCode } from './promo.js';

// Site content, edited by hand or through /admin. no-cache: always revalidate, so saved edits show up quickly.
const { site, sections } = await fetch('content.json', { cache: 'no-cache' }).then((r) => r.json());

const $ = (selector) => document.querySelector(selector);
const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (i) => String(i + 1).padStart(2, '0');
// A project marked "direct" skips the project panel: its tile and list entry open its first link in a new tab.
const directUrl = (project) => (project.direct ? project.links?.[0]?.url : null);

const info = $('.info');
const drawer = $('#drawer');
const tip = $('#tip');
let current = { index: null, section: null, project: null };

/* ---------- static parts ---------- */

$('.brand-name').textContent = site.name;
$('.tagline').textContent = site.tagline;
$('.sections ul').innerHTML = sections
  .map(
    (s, i) => `<li><a href="#/${s.id}" data-id="${s.id}" style="--accent:${s.color}">
      <span class="dot"></span><span class="label">${esc(s.title)}</span><span class="num">${num(i)}</span></a></li>`,
  )
  .join('');

/* ---------- 3D view (the page still works without it) ---------- */

// 'cube': sections on the faces of a cube. 'room': sections on the inner walls
// of a room, steered with a small cube. Order of precedence: ?view= in the
// address, the visitor's last choice, then the cube on phones and the site
// default elsewhere.
const VIEWS = ['cube', 'room'];
const HINTS = {
  cube: 'Drag the cube or use <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> to turn it. Click a tile to open it, <kbd>Esc</kbd> to go back.',
  room: 'Drag to look around, or turn the small cube. <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> turn to the next wall. Click a picture to open it, <kbd>Esc</kbd> to go back.',
};
const phoneQuery = matchMedia('(max-width: 820px)'); // the layout's phone breakpoint, in style.css
const phone = phoneQuery.matches;
let view = [new URLSearchParams(location.search).get('view'), localStorage.getItem('view'), phone ? 'cube' : site.view]
  .find((v) => VIEWS.includes(v)) ?? 'cube';
// The view to return to when the window widens past the phone breakpoint again.
let wideView = phone
  ? [new URLSearchParams(location.search).get('view'), localStorage.getItem('view'), site.view].find((v) => VIEWS.includes(v)) ?? 'cube'
  : view;

let createScene = null;
let cube = null;
try {
  ({ createScene } = await import('./scene.js'));
  startScene();
} catch (err) {
  console.warn('3D view unavailable, showing the plain page.', err);
  document.body.classList.add('no-webgl');
}

function startScene() {
  cube?.destroy();
  cube = createScene($('#scene'), $('#stage'), sections, {
    onSnap: (index) => go(index === null ? '' : sections[index].id, true),
    onTileClick,
    onHover,
    onSolve,
  }, { mode: view });
  cube.setSection(current.index, current.project);
  document.body.dataset.view = view;
  $('.hint').innerHTML = HINTS[view];
  for (const b of document.querySelectorAll('.view-switch button')) b.setAttribute('aria-pressed', b.dataset.view === view);
}

for (const b of document.querySelectorAll('.view-switch button'))
  b.addEventListener('click', () => {
    if (b.dataset.view === view || !cube) return;
    view = b.dataset.view;
    localStorage.setItem('view', view);
    // Drop a ?view= from the address so a reload keeps the choice.
    history.replaceState(history.state, '', location.pathname + location.hash);
    tip.hidden = true;
    startScene();
  });

// Narrowing to phone size switches to the cube; widening again restores the view from before.
phoneQuery.addEventListener('change', (e) => {
  if (e.matches) wideView = view;
  const next = e.matches ? 'cube' : wideView;
  if (next === view || !cube) return;
  view = next;
  tip.hidden = true;
  startScene();
});

function onTileClick(tile) {
  const section = sections[tile.section];
  if (tile.kind === 'back') go('');
  else if (tile.section !== current.index) go(section.id);
  else if (tile.kind === 'project') {
    const url = directUrl(tile.project);
    if (url) open(url, '_blank', 'noopener');
    else go(`${section.id}/${tile.project.id}`);
  }
  else if (tile.kind !== 'empty') go(section.id);
}

function onHover(tile) {
  if (!tile) { tip.hidden = true; return; }
  const section = sections[tile.section];
  tip.textContent =
    tile.kind === 'back' ? 'Back'
    : tile.section !== current.index ? `Go to ${section.title}`
    : tile.kind === 'project' ? tile.project.title
    : tile.kind === 'more' ? `All ${section.title.toLowerCase()}`
    : section.title;
  tip.hidden = false;
}
/* ---------- the cube puzzle's prize ---------- */

// Solving the cube on the "rubik" project's page wins a promo code (see promo.js), the same
// one each time in this browser. The offer is the project's "prize" text in content.json.
const prize = $('#prize');
function onSolve() {
  const project = sections.flatMap((s) => s.projects).find((p) => p.id === 'rubik');
  let code = localStorage.getItem('rubik-code');
  if (!code || !checkCode(code)) localStorage.setItem('rubik-code', (code = makeCode()));
  prize.querySelector('.prize-text').textContent = project?.prize ?? '';
  prize.querySelector('.prize-code').textContent = code;
  prize.querySelector('.prize-copy').textContent = 'Copy';
  tip.hidden = true;
  if (!prize.open) prize.showModal();
}
prize.querySelector('.prize-copy').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(prize.querySelector('.prize-code').textContent);
    e.target.textContent = 'Copied!';
  } catch {
    getSelection().selectAllChildren(prize.querySelector('.prize-code')); // copy by hand
  }
});
prize.querySelector('.prize-close').addEventListener('click', () => prize.close());

addEventListener('pointermove', (e) => {
  tip.style.left = `${e.clientX}px`;
  tip.style.top = `${e.clientY}px`;
});

/* ---------- routing: #/section or #/section/project ---------- */

function parseRoute() {
  const [sid, pid] = decodeURIComponent(location.hash.replace(/^#\/?/, '')).split('/');
  const index = sections.findIndex((s) => s.id === sid);
  const section = sections[index] ?? null;
  const project = section?.projects.find((p) => p.id === pid) ?? null;
  return { index: section ? index : null, section, project };
}

function go(path, replace = false) {
  const url = path ? `#/${path}` : location.pathname + location.search;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  applyRoute();
}

function applyRoute() {
  const next = parseRoute();
  cube?.setSection(next.index, next.project);
  if (next.section !== current.section || !info.hasChildNodes()) renderInfo(next.section, next.index);
  if (next.project !== current.project) renderDrawer(next.section, next.project);
  for (const a of document.querySelectorAll('.sections a')) {
    if (a.dataset.id === next.section?.id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.body.classList.toggle('has-section', !!next.section);
  document.body.style.setProperty('--accent', next.section?.color ?? '#8ab4ff');
  document.title = next.project
    ? `${next.project.title} · ${site.name}`
    : next.section ? `${next.section.title} · ${site.name}` : site.title;
  current = next;
}

addEventListener('hashchange', applyRoute);
addEventListener('popstate', applyRoute);

/* ---------- side panel ---------- */

function renderInfo(section, index) {
  info.scrollTop = 0;
  if (!section) {
    info.innerHTML = `<p class="intro">${esc(site.intro)}</p>`;
    return;
  }
  info.innerHTML = `
    <p class="kicker">${num(index)} / ${num(sections.length - 1)}</p>
    <h2>${esc(section.title)}</h2>
    <p class="blurb">${esc(section.blurb)}</p>
    <ul class="projects">${section.projects
      .map(
        (p) => `<li><a href="${esc(directUrl(p) ?? `#/${section.id}/${p.id}`)}"${directUrl(p) ? ' target="_blank" rel="noopener"' : ''}>
          <span class="t">${esc(p.title)}</span>
          <span class="m">${esc([p.kicker, ...(p.tags ?? [])].filter(Boolean).join(' · '))}</span></a></li>`,
      )
      .join('')}</ul>`;
}

/* ---------- project drawer ---------- */

function renderDrawer(section, project) {
  const open = !!project;
  document.body.classList.toggle('drawer-open', open);
  drawer.inert = !open;
  if (!open) return;

  const list = section.projects;
  const i = list.indexOf(project);
  const prev = list[(i - 1 + list.length) % list.length];
  const next = list[(i + 1) % list.length];
  const paragraphs = (project.description ?? '').split(/\n\s*\n/).filter(Boolean);
  const external = (url) => (/^(mailto|tel):/.test(url) ? '' : ' target="_blank" rel="noopener"');

  drawer.innerHTML = `
    <button class="close" type="button" aria-label="Close">×</button>
    ${project.image ? `<div class="media"><img src="${esc(project.image)}" alt=""></div>` : ''}
    <p class="kicker">${esc([section.title, project.kicker].filter(Boolean).join(' · '))}</p>
    <h3 id="drawer-title" tabindex="-1">${esc(project.title)}</h3>
    ${project.summary ? `<p class="summary">${esc(project.summary)}</p>` : ''}
    ${paragraphs.length ? `<div class="body">${paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</div>` : ''}
    ${project.tags?.length ? `<ul class="tags">${project.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${project.links?.length ? `<div class="links">${project.links
      .map((l, k) => `<a class="btn${k ? ' secondary' : ''}" href="${esc(l.url)}"${external(l.url)}>${esc(l.label)}</a>`)
      .join('')}</div>` : ''}
    ${list.length > 1 ? `<nav class="pager" aria-label="More in ${esc(section.title)}">
      <a href="#/${section.id}/${prev.id}">← ${esc(prev.title)}</a>
      <a href="#/${section.id}/${next.id}">${esc(next.title)} →</a></nav>` : ''}`;
  drawer.scrollTop = 0;
  drawer.querySelector('.close').addEventListener('click', () => go(section.id));
  drawer.querySelector('h3').focus({ preventScroll: true });
}

/* ---------- keyboard ---------- */

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (prize.open) return; // Esc closes the prize, and nothing else
    if (current.project) go(current.section.id);
    else if (current.section) go('');
    return;
  }
  if (!cube || e.target !== document.body || e.altKey || e.ctrlKey || e.metaKey) return;
  // e.code is the key's place on the keyboard, so WASD works whatever the keyboard layout.
  const dir = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
    KeyA: [1, 0], KeyD: [-1, 0], KeyW: [0, 1], KeyS: [0, -1] }[e.code];
  if (!dir) return;
  e.preventDefault();
  cube.step(...dir);
});

/* ---------- mobile header height, used to place the cube below it ---------- */

const header = $('.brand-bar');
new ResizeObserver(() => document.body.style.setProperty('--header-h', `${header.offsetHeight}px`)).observe(header);

applyRoute();
