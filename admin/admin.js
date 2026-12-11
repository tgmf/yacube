/*
 * Site admin: edits ../content.json in the GitHub repository through the
 * GitHub API, so it works on GitHub Pages with no server. Each save is a
 * commit; Pages then republishes the site.
 */

import { checkCode } from '../js/promo.js';

const FACES = ['Front', 'Right', 'Top', 'Back', 'Left', 'Bottom'];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TILE_SLOTS = 8;
const STORE = 'site-admin';
const app = document.getElementById('app');

let cfg = loadConfig();
let data = null;            // content being edited
let sha = null;             // sha of the loaded content.json, so a save can't overwrite newer edits
let saved = '';             // content as last loaded or saved, to tell whether there are changes
let sel = { view: 'site', section: 0, project: null };
let busy = false;
const pending = new Map();  // image path -> File, committed on save
const previews = new Map(); // image path -> local object URL

/* ---------- helpers ---------- */

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((c) => c != null && c !== false));
  return el;
}

const slugify = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (b64) => Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0));

/** Drop empty optional values so content.json stays tidy. */
function clean(value, key) {
  if (Array.isArray(value)) return value.map((v) => clean(v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const c = clean(v, k);
      if (c === '' || (Array.isArray(c) && !c.length && k !== 'projects')) continue;
      out[k] = c;
    }
    return out;
  }
  return typeof value === 'string' ? value.trim() : value;
}
const serialize = () => JSON.stringify(clean(data), null, 2) + '\n';
const isDirty = () => !!data && (pending.size > 0 || serialize() !== saved);

const imageSrc = (path) => previews.get(path) ?? (/^(https?:)?\/\//.test(path) ? path : `../${path}`);

/* ---------- settings and GitHub ---------- */

function loadConfig() {
  const c = JSON.parse(localStorage.getItem(STORE) || '{}');
  c.token = localStorage.getItem(`${STORE}:token`) || sessionStorage.getItem(`${STORE}:token`) || '';
  if (!c.repo && location.hostname.endsWith('.github.io')) {
    const owner = location.hostname.split('.')[0];
    const first = location.pathname.split('/')[1];
    c.repo = first && first !== 'admin' ? `${owner}/${first}` : `${owner}/${location.hostname}`;
  }
  return { branch: 'main', dir: '', remember: true, ...c };
}

function storeConfig() {
  const { token, ...rest } = cfg;
  localStorage.setItem(STORE, JSON.stringify(rest));
  localStorage.removeItem(`${STORE}:token`);
  sessionStorage.removeItem(`${STORE}:token`);
  if (token) (cfg.remember ? localStorage : sessionStorage).setItem(`${STORE}:token`, token);
}

async function gh(file, init) {
  const path = [cfg.dir, file].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${path}` +
    (init ? '' : `?ref=${encodeURIComponent(cfg.branch)}`);
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cfg.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message || res.statusText), { status: res.status });
  return body;
}

const put = (file, content, message, fileSha) =>
  gh(file, { method: 'PUT', body: JSON.stringify({ message, content, branch: cfg.branch, ...(fileSha && { sha: fileSha }) }) });

async function load() {
  const file = await gh('content.json');
  data = JSON.parse(new TextDecoder().decode(fromBase64(file.content)));
  sha = file.sha;
  saved = serialize();
}

function explain(e) {
  if (e.status === 401) return 'GitHub did not accept the token. It may be mistyped or expired.';
  if (e.status === 403) return 'The token is not allowed to do this. It needs "Contents: Read and write" on this repository.';
  if (e.status === 404)
    return `Could not find content.json in ${cfg.repo} (branch "${cfg.branch}"${cfg.dir ? `, folder "${cfg.dir}"` : ''}). ` +
      'Check those, and that the token has access to this repository.';
  if (e instanceof TypeError) return 'Could not reach GitHub. Check your connection.';
  return e.message;
}

/* ---------- saving ---------- */

function problems() {
  const out = [];
  const sectionIds = new Set();
  if (!data.site.name?.trim()) out.push('Site: the name is empty.');
  data.sections.forEach((s, i) => {
    const where = `${s.title?.trim() || 'Untitled'} (${FACES[i].toLowerCase()} face)`;
    if (!s.title?.trim()) out.push(`${where}: the title is empty.`);
    if (!SLUG.test(s.id ?? '')) out.push(`${where}: the URL name may use only a–z, 0–9 and single dashes.`);
    else if (sectionIds.has(s.id)) out.push(`${where}: another section already uses the URL name "${s.id}".`);
    sectionIds.add(s.id);
    const projectIds = new Set();
    s.projects.forEach((p) => {
      const pw = `${where} › ${p.title?.trim() || 'Untitled'}`;
      if (!p.title?.trim()) out.push(`${pw}: the title is empty.`);
      if (!SLUG.test(p.id ?? '')) out.push(`${pw}: the URL name may use only a–z, 0–9 and single dashes.`);
      else if (projectIds.has(p.id)) out.push(`${pw}: another project in this section uses the URL name "${p.id}".`);
      projectIds.add(p.id);
      (p.links ?? []).forEach((l, k) => {
        if ((l.label?.trim() || l.url?.trim()) && !l.url?.trim()) out.push(`${pw}: link ${k + 1} has no address.`);
        if (l.url?.trim() && !l.label?.trim()) out.push(`${pw}: link ${k + 1} has no button text.`);
      });
    });
  });
  return out;
}

async function save() {
  const issues = problems();
  showNotice(issues.length ? ['Fix these before saving:', ...issues] : []);
  if (issues.length) return;
  busy = true;
  renderBar();
  try {
    const used = JSON.stringify(data);
    for (const [path, file] of pending) {
      if (used.includes(JSON.stringify(path))) {
        setStatus(`Uploading ${path}…`);
        await put(path, toBase64(new Uint8Array(await file.arrayBuffer())), `Add ${path}`);
      }
      pending.delete(path);
    }
    setStatus('Saving content…');
    const text = serialize();
    const res = await put('content.json', toBase64(new TextEncoder().encode(text)), 'Update site content', sha);
    sha = res.content.sha;
    saved = text;
    setStatus('Saved. GitHub Pages usually publishes it within a minute or two.', 'ok');
  } catch (e) {
    setStatus(
      e.status === 409
        ? 'Not saved: content.json was changed on GitHub after you opened this page. Reload to get the latest version (changes made here since then will be lost).'
        : `Not saved: ${explain(e)}`,
      'error',
    );
  } finally {
    busy = false;
    renderBar();
  }
}

/* ---------- sign-in ---------- */

function renderLogin(error) {
  const repo = h('input', { value: cfg.repo ?? '', placeholder: 'owner/repository', required: true });
  const branch = h('input', { value: cfg.branch, required: true });
  const dir = h('input', { value: cfg.dir, placeholder: 'Leave empty if the site is at the top of the repository' });
  const token = h('input', { type: 'password', value: cfg.token, required: true, autocomplete: 'off' });
  const remember = h('input', { type: 'checkbox', checked: cfg.remember });
  const submit = h('button', { class: 'primary', type: 'submit' }, 'Connect');

  async function connect(e) {
    e.preventDefault();
    cfg = {
      repo: repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, ''),
      branch: branch.value.trim(),
      dir: dir.value.trim().replace(/^\/+|\/+$/g, ''),
      token: token.value.trim(),
      remember: remember.checked,
    };
    storeConfig();
    submit.disabled = true;
    submit.textContent = 'Connecting…';
    try {
      await load();
      render();
    } catch (err) {
      renderLogin(explain(err));
    }
  }

  app.replaceChildren(
    h('main', { class: 'login' },
      h('h1', {}, 'Site admin'),
      h('p', { class: 'muted' },
        'Edit the site’s sections and projects. Saving commits content.json to your GitHub repository, and GitHub Pages republishes the site.'),
      error && h('p', { class: 'error', role: 'alert' }, error),
      h('form', { onsubmit: connect },
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Repository'), repo),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Branch'), branch),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Site folder in the repository'), dir,
          h('small', {}, 'The folder that holds index.html and content.json, e.g. "icube" or "docs".')),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'GitHub token'), token),
        h('label', { class: 'check' }, remember, 'Remember the token on this device'),
        submit,
      ),
      h('details', {},
        h('summary', {}, 'How to make a token'),
        h('ol', {},
          h('li', {}, 'Open ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' },
            'GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token'), '.'),
          h('li', {}, 'Repository access: Only select repositories → pick this site’s repository.'),
          h('li', {}, 'Permissions → Repository permissions → Contents: Read and write. Nothing else is needed.'),
          h('li', {}, 'Pick an expiry date, generate, and paste the token above.'),
        ),
        h('p', { class: 'muted' },
          'The token stays in this browser and is only sent to api.github.com. Anyone who can use this browser profile could use it, so leave "Remember" off on shared computers.'),
      ),
    ),
  );
}

/* ---------- editor ---------- */

let bar, statusEl, notice, side, main;

function render() {
  if (!data) return renderLogin();
  statusEl = h('span', { class: 'status', role: 'status' });
  bar = h('header', { class: 'bar' });
  notice = h('div', { class: 'notice', hidden: true });
  side = h('nav', { class: 'side', 'aria-label': 'Content' });
  main = h('main', { class: 'main' });
  app.replaceChildren(bar, notice, h('div', { class: 'layout' }, side, main));
  renderBar();
  renderSide();
  renderMain();
}

function renderBar() {
  const dirty = isDirty();
  bar.replaceChildren(
    h('strong', {}, 'Site admin'),
    h('span', { class: 'muted' }, `${cfg.repo} · ${cfg.branch}`),
    statusEl,
    h('a', { href: '../', target: '_blank', rel: 'noopener' }, 'View site ↗'),
    h('button', { class: 'primary', disabled: busy || !dirty, onclick: save },
      busy ? 'Saving…' : dirty ? 'Save changes' : 'No changes'),
    h('button', { onclick: disconnect }, 'Sign out'),
  );
}

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`;
}

function showNotice(lines) {
  notice.hidden = !lines.length;
  notice.replaceChildren(...lines.map((l, i) => h(i ? 'li' : 'p', {}, l)));
}

function changed() {
  renderBar();
  if (statusEl.classList.contains('ok')) setStatus('');
}

function disconnect() {
  if (isDirty() && !confirm('Sign out and discard unsaved changes?')) return;
  cfg.token = '';
  storeConfig();
  data = null;
  pending.clear();
  renderLogin();
}

function select(next) {
  sel = { ...sel, ...next };
  renderSide();
  renderMain();
}

function move(list, i, d) {
  const j = i + d;
  if (j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j], list[i]];
  changed();
  return true;
}

function renderSide() {
  side.replaceChildren(
    h('button', { class: `pick${sel.view === 'site' ? ' active' : ''}`, onclick: () => select({ view: 'site' }) },
      h('span', { class: 't' }, 'Site'), h('span', { class: 'm' }, 'Name, tagline, intro')),
    h('h2', {}, 'Sections'),
    h('p', { class: 'muted small' }, 'Each section is a face of the cube. Reorder to move it to another face.'),
    ...data.sections.map((s, i) =>
      h('div', { class: `row${sel.view === 'section' && sel.section === i ? ' active' : ''}` },
        h('button', { class: 'pick', onclick: () => select({ view: 'section', section: i, project: null }) },
          h('span', { class: 'dot', style: { background: s.color } }),
          h('span', { class: 't' }, s.title || 'Untitled'),
          h('span', { class: 'm' }, `${FACES[i]} · ${s.projects.length}`)),
        h('button', { class: 'icon', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0,
          onclick: () => move(data.sections, i, -1) && select({ section: sel.section === i ? i - 1 : sel.section === i - 1 ? i : sel.section }) }, '↑'),
        h('button', { class: 'icon', title: 'Move down', 'aria-label': 'Move down', disabled: i === data.sections.length - 1,
          onclick: () => move(data.sections, i, 1) && select({ section: sel.section === i ? i + 1 : sel.section === i + 1 ? i : sel.section }) }, '↓'),
      )),
  );
}

/** An input bound to obj[key]. */
function input(obj, key, { rows, type = 'text', onChange, ...props } = {}) {
  const el = rows ? h('textarea', { rows, ...props }) : h('input', { type, ...props });
  el.value = obj[key] ?? '';
  el.addEventListener('input', () => {
    obj[key] = el.value;
    changed();
    onChange?.();
  });
  return el;
}

function field(label, obj, key, { hint, ...opts } = {}) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), input(obj, key, opts), hint && h('small', {}, hint));
}

/** A drop-down bound to obj[key]; options are [value, label] pairs. */
function choice(label, obj, key, options, hint) {
  const el = h('select', {}, ...options.map(([value, text]) => h('option', { value }, text)));
  el.value = obj[key] ?? options[0][0];
  el.addEventListener('change', () => {
    obj[key] = el.value;
    changed();
  });
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), el, hint && h('small', {}, hint));
}

let projectList, projectPane;

function renderMain() {
  showNotice([]);
  if (sel.view === 'site') {
    main.replaceChildren(
      h('section', { class: 'pane' },
        h('h2', {}, 'Site'),
        field('Name', data.site, 'name', { hint: 'Shown next to the logo.' }),
        field('Browser tab title', data.site, 'title'),
        field('Tagline', data.site, 'tagline', { hint: 'Under the name, on wide screens.' }),
        field('Intro', data.site, 'intro', { rows: 4, hint: 'Shown on the start view, before a section is picked.' }),
        choice('Default view', data.site, 'view', [
          ['cube', 'Cube: projects on the faces of a cube'],
          ['room', 'Room: projects on the walls inside a big cube'],
        ], 'What first-time visitors see on wide screens; phones start with the cube. Visitors can switch, and their choice is remembered.'),
      ),
    );
    return;
  }
  const s = data.sections[sel.section];
  const refresh = () => { renderSide(); renderProjectList(); };
  projectList = h('div', { class: 'projects' });
  projectPane = h('section', { class: 'pane' });
  main.replaceChildren(
    h('section', { class: 'pane' },
      h('h2', {}, `${FACES[sel.section]} face`),
      field('Title', s, 'title', { onChange: refresh }),
      field('URL name', s, 'id', { hint: 'Used in links: #/<this>. Letters a–z, digits and dashes.' }),
      field('Colour', s, 'color', { type: 'color', onChange: refresh }),
      field('Intro', s, 'blurb', { rows: 3 }),
      projectList,
    ),
    projectPane,
  );
  renderProjectList();
  renderProject();
}

function renderProjectList() {
  const s = data.sections[sel.section];
  const onTiles = s.projects.length > TILE_SLOTS ? TILE_SLOTS - 1 : TILE_SLOTS;
  const pick = (i) => { sel.project = i; renderProjectList(); renderProject(); };
  projectList.replaceChildren(...[
    h('div', { class: 'list-head' },
      h('h3', {}, 'Projects'),
      h('button', { onclick: addProject }, '+ Add project')),
    s.projects.length > TILE_SLOTS &&
      h('p', { class: 'muted small' },
        `The cube shows the first ${onTiles} and a "+${s.projects.length - onTiles} more" tile. All of them appear in the side list.`),
    !s.projects.length && h('p', { class: 'muted small' }, 'No projects yet.'),
    ...s.projects.map((p, i) =>
      h('div', { class: `row${sel.project === i ? ' active' : ''}` },
        h('button', { class: 'pick', onclick: () => pick(i) },
          h('span', { class: 't' }, p.title || 'Untitled'),
          h('span', { class: 'm' }, i < onTiles ? `Tile ${i + 1}` : 'List only')),
        h('button', { class: 'icon', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0,
          onclick: () => move(s.projects, i, -1) && pick(sel.project === i ? i - 1 : sel.project === i - 1 ? i : sel.project) }, '↑'),
        h('button', { class: 'icon', title: 'Move down', 'aria-label': 'Move down', disabled: i === s.projects.length - 1,
          onclick: () => move(s.projects, i, 1) && pick(sel.project === i ? i + 1 : sel.project === i + 1 ? i : sel.project) }, '↓'),
        h('button', { class: 'icon danger', title: 'Delete', 'aria-label': 'Delete', onclick: () => deleteProject(i) }, '✕'),
      )),
  ].filter(Boolean));
  renderSide();
}

function addProject() {
  const s = data.sections[sel.section];
  let n = s.projects.length + 1;
  while (s.projects.some((p) => p.id === `project-${n}`)) n++;
  s.projects.push({ id: `project-${n}`, title: 'New project', summary: '' });
  sel.project = s.projects.length - 1;
  changed();
  renderProjectList();
  renderProject();
  projectPane.querySelector('input')?.select();
}

function deleteProject(i) {
  const s = data.sections[sel.section];
  if (!confirm(`Delete "${s.projects[i].title || 'Untitled'}"? It is removed from the site when you save.`)) return;
  s.projects.splice(i, 1);
  sel.project = sel.project === i ? null : sel.project > i ? sel.project - 1 : sel.project;
  changed();
  renderProjectList();
  renderProject();
}

function renderProject() {
  const s = data.sections[sel.section];
  const p = s.projects[sel.project];
  if (!p) {
    projectPane.replaceChildren(h('p', { class: 'muted empty' }, 'Pick a project to edit it, or add one.'));
    return;
  }
  const idField = field('URL name', p, 'id', { hint: `Used in links: #/${s.id}/<this>. Letters a–z, digits and dashes.` });
  projectPane.replaceChildren(
    h('h2', {}, 'Project'),
    field('Title', p, 'title', {
      onChange: () => renderProjectList(),
      // A new project takes its URL name from its title, unless one was typed by hand.
      onblur: () => {
        if (/^project-\d+$/.test(p.id) && slugify(p.title)) {
          p.id = idField.querySelector('input').value = slugify(p.title);
          changed();
        }
      },
    }),
    idField,
    field('Label', p, 'kicker', { hint: 'Small text above the title, such as a year or "Client work".' }),
    field('Summary', p, 'summary', { rows: 3, hint: 'One or two sentences.' }),
    field('Description', p, 'description', { rows: 8, hint: 'Optional. Leave a blank line between paragraphs.' }),
    tagsField(p),
    imageField(p),
    linksField(p),
    directField(p),
    p.id === 'rubik' && prizeFields(p),
  );
}

/** The "rubik" project turns the site's cube into a puzzle; solving it wins a promo code. */
function prizeFields(p) {
  const result = h('small', { role: 'status' });
  const code = h('input', {
    placeholder: 'CUBE-XXXX-XXXX',
    oninput: () => {
      const ok = checkCode(code.value);
      result.textContent = !code.value.trim() ? '' : ok ? '✓ A genuine code.' : '✗ Not a code the cube gives out.';
      result.style.color = ok ? 'var(--ok)' : 'var(--error)';
    },
  });
  return h('div', { class: 'projects' },
    h('h3', { style: { marginBottom: '12px' } }, 'Cube puzzle prize'),
    field('Prize text', p, 'prize', { rows: 3, hint: 'Shown with the promo code to visitors who solve the cube on this project\'s page.' }),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Check a code'), code,
      result, h('small', {}, 'Paste a code someone sent you. Each solver gets their own; anyone who reads the site\'s code could make one, so treat it as a fun check, not a lock.')),
  );
}

function tagsField(p) {
  const el = h('input', { value: (p.tags ?? []).join(', ') });
  el.addEventListener('input', () => {
    p.tags = el.value.split(',').map((t) => t.trim()).filter(Boolean);
    changed();
  });
  return h('label', { class: 'field' }, h('span', { class: 'label' }, 'Tags'), el, h('small', {}, 'Separate with commas.'));
}

function imageField(p) {
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (!f) return;
    const ext = (f.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
    const path = `media/${slugify(f.name.replace(/\.[^.]+$/, '')) || 'image'}-${Date.now().toString(36)}${ext}`;
    pending.set(path, f);
    previews.set(path, URL.createObjectURL(f));
    p.image = path;
    changed();
    renderProject();
    if (f.size > 2 * 1024 * 1024)
      setStatus(`That image is ${(f.size / 1048576).toFixed(1)} MB. Smaller files (under 500 KB) load much faster.`, 'warn');
  });
  return h('div', { class: 'field' },
    h('span', { class: 'label' }, 'Image'),
    p.image && h('img', { class: 'thumb', src: imageSrc(p.image), alt: '' }),
    h('div', { class: 'inline' },
      h('button', { type: 'button', onclick: () => file.click() }, p.image ? 'Replace…' : 'Upload…'),
      p.image && h('button', { type: 'button', onclick: () => { delete p.image; changed(); renderProject(); } }, 'Remove'),
      file),
    h('small', {}, p.image
      ? `${p.image}${pending.has(p.image) ? ' (uploaded when you save)' : ''}`
      : 'Optional. Shown on the tile and at the top of the project panel. Square pictures fit tiles best.'),
  );
}

function directField(p) {
  const box = h('input', { type: 'checkbox', checked: !!p.direct });
  box.addEventListener('change', () => {
    if (box.checked) p.direct = true;
    else delete p.direct;
    changed();
  });
  return h('label', { class: 'check' }, box, 'Open the first link straight from the tile, without the project panel');
}

function linksField(p) {
  const links = (p.links ??= []);
  const redo = () => { changed(); renderProject(); };
  return h('div', { class: 'field' },
    h('span', { class: 'label' }, 'Links'),
    ...links.map((l, i) =>
      h('div', { class: 'link-row' },
        input(l, 'label', { placeholder: 'Button text', 'aria-label': `Link ${i + 1} text` }),
        input(l, 'url', { placeholder: 'https://…  or  mailto:…', 'aria-label': `Link ${i + 1} address` }),
        h('button', { class: 'icon danger', type: 'button', title: 'Remove link', 'aria-label': 'Remove link',
          onclick: () => { links.splice(i, 1); redo(); } }, '✕'))),
    h('div', { class: 'inline' },
      h('button', { type: 'button', onclick: () => { links.push({ label: '', url: '' }); redo(); } }, '+ Add link')),
    h('small', {}, 'The first link is the main button.'),
  );
}

/* ---------- start ---------- */

addEventListener('beforeunload', (e) => { if (isDirty()) e.preventDefault(); });

if (cfg.repo && cfg.token) {
  app.replaceChildren(h('p', { class: 'muted empty' }, 'Loading…'));
  load().then(render, (e) => renderLogin(explain(e)));
} else {
  renderLogin();
}
