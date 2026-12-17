/**
 * AstroCastom — рантайм: Astro як нативний веб-застосунок.
 *
 * Усе працює у браузері: .astro-файли завантажуються fetch'ем, компілюються
 * у JS (astro/compiler.js), рендеряться в HTML і вставляються в сторінку.
 * Навігація — без перезавантаження (History API + View Transitions),
 * офлайн і встановлення — через service worker і manifest.
 */
import { compile } from './compiler.js';

const ROOT = new URL('../', import.meta.url);
const BASE = ROOT.pathname; // напр. "/" або "/my-site/"
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const IS_DEV = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || location.hostname.endsWith('.localhost');

const DEFAULTS = {
  site: undefined,
  srcDir: 'src',
  routes: [],
  prefetch: true,
  viewTransitions: true,
  serviceWorker: true,
  devReload: true,
  env: {},
};

let config = { ...DEFAULTS };
try {
  const mod = await import(new URL('astro.config.js', ROOT).href);
  config = { ...DEFAULTS, ...(mod.default || {}) };
} catch (e) {
  if (!/Failed to fetch|404|Cannot find|error loading/i.test(String(e))) console.warn('[astro] astro.config.js:', e);
}
const PAGES = new URL(`${config.srcDir.replace(/^\/|\/$/g, '')}/pages/`, ROOT);
const env = { ...config.env, MODE: IS_DEV ? 'development' : 'production', DEV: IS_DEV, PROD: !IS_DEV, BASE_URL: BASE, SITE: config.site };

/* ------------------------------------------------------------------ */
/* Рендеринг                                                          */
/* ------------------------------------------------------------------ */

class HTMLString extends String {}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
export const unescapeHTML = (s) => new HTMLString(s ?? '');

class Redirect {
  constructor(location, status = 302) {
    this.location = String(location);
    this.status = status;
  }
}

class NotFoundError extends Error {}

async function toHTML(v) {
  v = await v;
  if (v == null || v === false || v === true) return '';
  if (v instanceof HTMLString) return v.toString();
  if (typeof v === 'string') return escapeHTML(v);
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (Array.isArray(v)) return (await Promise.all(v.map(toHTML))).join('');
  if (typeof v === 'function') return '';
  if (typeof Node !== 'undefined' && v instanceof Node) return v.outerHTML ?? escapeHTML(v.textContent);
  if (typeof v === 'object') {
    if (typeof v[Symbol.asyncIterator] === 'function') {
      let s = '';
      for await (const x of v) s += await toHTML(x);
      return s;
    }
    if (typeof v[Symbol.iterator] === 'function') return toHTML([...v]);
  }
  return escapeHTML(v);
}

async function $$render(strings, ...values) {
  const parts = await Promise.all(values.map(toHTML));
  let out = strings[0];
  for (let i = 0; i < parts.length; i++) out += parts[i] + strings[i + 1];
  return new HTMLString(out);
}

function $$classList(v) {
  const out = new Set();
  const add = (x) => {
    if (!x) return;
    if (typeof x === 'string' || x instanceof String) String(x).split(/\s+/).forEach((c) => c && out.add(c));
    else if (Array.isArray(x) || x instanceof Set) for (const y of x) add(y);
    else if (typeof x === 'object') for (const [k, on] of Object.entries(x)) if (on) add(k);
  };
  add(v);
  return [...out].join(' ');
}

const styleObject = (o) =>
  Object.entries(o)
    .filter(([, v]) => v != null && v !== false && v !== '')
    .map(([k, v]) => `${k.startsWith('--') ? k : k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}:${v}`)
    .join(';');

function $$attr(name, value) {
  if (value == null) return '';
  const isData = /^(aria|data)-/.test(name);
  if (value === false) return isData ? new HTMLString(` ${name}="false"`) : '';
  if (value === true) return new HTMLString(isData ? ` ${name}="true"` : ` ${name}`);
  if (name === 'class' && typeof value === 'object' && !(value instanceof String)) value = $$classList(value);
  if (name === 'style' && typeof value === 'object' && !(value instanceof String)) value = styleObject(value);
  if (typeof value === 'object' && value?.src && (name === 'src' || name === 'href')) value = value.src;
  return new HTMLString(` ${name}="${escapeHTML(value)}"`);
}

function $$spread(obj) {
  if (!obj || typeof obj !== 'object') return '';
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (/^(client|server|is|set):/.test(k)) continue;
    out += $$attr(k === 'class:list' ? 'class' : k, k === 'class:list' ? $$classList(v) : v);
  }
  return new HTMLString(out);
}

async function $$unescape(v) {
  v = await v;
  if (v == null) return '';
  if (v instanceof HTMLString) return v;
  if (typeof Response !== 'undefined' && v instanceof Response) return new HTMLString(await v.text());
  if (Array.isArray(v)) return new HTMLString((await Promise.all(v.map($$unescape))).join(''));
  return new HTMLString(String(v));
}

function $$slot(slots, name, fallback) {
  const fn = slots?.[name];
  if (fn) return fn();
  return fallback ? fallback() : '';
}

const $$slotValue = (v, args) => (typeof v === 'function' ? v(...args) : v);

async function $$component(result, Comp, name, props, slots) {
  if (Comp == null) throw new Error(`Компонент <${name}> не визначено. Чи імпортовано його у фронтматері?`);
  if (Comp.isAstroComponent) return renderComponent(result, Comp, props, slots);
  if (typeof Comp === 'function') {
    const children = slots.default ? new HTMLString(await toHTML(slots.default())) : undefined;
    const out = await Comp({ ...props, children }, { slots, result });
    return typeof out === 'string' ? new HTMLString(out) : out;
  }
  throw new Error(`<${name}> не є компонентом`);
}

function createComponent(def) {
  return Object.freeze({ isAstroComponent: true, ...def });
}

function createCookies() {
  const read = () => Object.fromEntries(document.cookie.split(/;\s*/).filter(Boolean).map((c) => {
    const i = c.indexOf('=');
    return [decodeURIComponent(c.slice(0, i)), decodeURIComponent(c.slice(i + 1))];
  }));
  return {
    get: (k) => (k in read() ? { value: read()[k], json: () => JSON.parse(read()[k]) } : undefined),
    has: (k) => k in read(),
    set: (k, v, o = {}) => {
      const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
      let c = `${encodeURIComponent(k)}=${encodeURIComponent(val)}; path=${o.path || '/'}`;
      if (o.maxAge != null) c += `; max-age=${o.maxAge}`;
      if (o.expires) c += `; expires=${new Date(o.expires).toUTCString()}`;
      if (o.sameSite) c += `; samesite=${o.sameSite}`;
      if (o.secure) c += '; secure';
      document.cookie = c;
    },
    delete: (k, o = {}) => {
      document.cookie = `${encodeURIComponent(k)}=; path=${o.path || '/'}; max-age=0`;
    },
  };
}

function createAstro(result, Comp, props, slots) {
  return {
    props,
    params: result.params,
    url: result.url,
    site: config.site ? new URL(config.site) : undefined,
    generator: 'AstroCastom (native web app)',
    locals: result.locals,
    cookies: result.cookies,
    self: Comp,
    get request() {
      return new Request(result.url.href);
    },
    slots: {
      has: (n) => !!slots?.[n],
      render: async (n, args = []) => (slots?.[n] ? toHTML(slots[n](...args)) : ''),
    },
    redirect: (to, status) => new Redirect(to, status),
    rewrite: (to) => new Redirect(to, 200),
  };
}

async function renderComponent(result, Comp, props, slots) {
  result.components.add(Comp);
  const out = await Comp.render(result, createAstro(result, Comp, props, slots), props, slots);
  if (out instanceof Redirect) throw out;
  return out;
}

export const h = { $$render, $$component, $$attr, $$spread, $$slot, $$slotValue, $$classList, $$unescape };

/* ------------------------------------------------------------------ */
/* Модулі                                                             */
/* ------------------------------------------------------------------ */

const moduleCache = new Map();
const cssLinks = new Map();

async function fetchText(url, { expectHTML = false } = {}) {
  const res = await fetch(url, { cache: 'no-cache' });
  const type = res.headers.get('content-type') || '';
  // SPA-фолбек сервера віддає index.html замість відсутнього файлу — це теж «не знайдено»
  if (res.status === 404 || (!expectHTML && res.ok && type.includes('text/html'))) throw new NotFoundError(`Файл не знайдено: ${url}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}

function ensureStylesheet(href) {
  if (cssLinks.has(href)) return cssLinks.get(href).ready;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.astroCss = '';
  const ready = new Promise((resolve) => {
    link.onload = link.onerror = resolve;
    setTimeout(resolve, 3000);
  });
  cssLinks.set(href, { link, ready });
  document.head.append(link);
  return ready;
}

const Image = (props) => {
  const { src, alt = '', width, height, ...rest } = props;
  const s = typeof src === 'object' ? src : { src };
  return $$render`<img${$$attr('src', s.src)}${$$attr('alt', alt)}${$$attr('width', width ?? s.width)}${$$attr('height', height ?? s.height)} loading="lazy" decoding="async"${$$spread(rest)}>`;
};

const VIRTUAL = {
  'astro:transitions': () => ({ ClientRouter: () => '', ViewTransitions: () => '', fade: () => ({}), slide: () => ({}) }),
  'astro:transitions/client': () => import(import.meta.url),
  'astro:assets': () => ({ Image, Picture: Image }),
  'astro:runtime': () => import(import.meta.url),
};

async function importModule(spec, from) {
  if (VIRTUAL[spec]) return VIRTUAL[spec]();
  const isRelative = /^(\.{1,2}\/|\/)/.test(spec) || /^[a-z][\w+.-]*:\/\//i.test(spec);
  if (!isRelative) return import(spec); // bare specifier → import map у index.html
  const url = new URL(spec, from).href;
  if (!moduleCache.has(url)) {
    const p = loadModule(url);
    moduleCache.set(url, p);
    p.catch(() => moduleCache.delete(url));
  }
  return moduleCache.get(url);
}

async function loadModule(url) {
  const u = new URL(url);
  const path = u.pathname.toLowerCase();
  if (u.searchParams.has('raw')) return { default: await fetchText(url) };
  if (u.searchParams.has('url')) return { default: url.replace(/[?&]url\b/, '') };
  if (path.endsWith('.astro')) {
    const source = await fetchText(url);
    const { code } = compile(source, { file: url });
    let factory;
    try {
      factory = new AsyncFunction('$$rt', code);
    } catch (e) {
      e.message = `${e.message}\n    у згенерованому коді ${url}`;
      throw e;
    }
    return { default: await factory(RT) };
  }
  if (path.endsWith('.json')) return { default: JSON.parse(await fetchText(url)) };
  if (path.endsWith('.css')) {
    await ensureStylesheet(url);
    return { default: url };
  }
  if (/\.(svg|png|jpe?g|gif|webp|avif|ico|mp4|webm|mp3|woff2?)$/.test(path)) {
    const format = path.split('.').pop();
    return { default: { src: url, format, toString: () => url } };
  }
  if (/\.(md|txt|html)$/.test(path)) return { default: await fetchText(url, { expectHTML: true }) };
  return import(url);
}

const RT = { h, env, createComponent, import: importModule };

/* ------------------------------------------------------------------ */
/* Маршрути                                                           */
/* ------------------------------------------------------------------ */

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compileRoute(entry) {
  const file = entry.replace(/^\/+/, '').replace(/\.astro$/, '');
  const segs = file.split('/').filter(Boolean);
  if (segs.at(-1) === 'index') segs.pop();
  const keys = [];
  let re = '';
  let score = '';
  for (const seg of segs) {
    const rest = /^\[\.\.\.([^\]]+)\]$/.exec(seg);
    if (rest) {
      keys.push(rest[1]);
      re += '(?:/(.*))?';
      score += '1';
      continue;
    }
    let dynamic = false;
    re += '/' + seg.split(/(\[[^\]]+\])/).map((p) => {
      const m = /^\[([^\]]+)\]$/.exec(p);
      if (!m) return escRe(p);
      dynamic = true;
      keys.push(m[1]);
      return '([^/]+?)';
    }).join('');
    score += dynamic ? '2' : '3';
  }
  return { file: `${file}.astro`, re: new RegExp(`^${re}/?$`), keys, score };
}

const routes = (config.routes || [])
  .map(compileRoute)
  .sort((a, b) => (a.score === b.score ? 0 : a.score > b.score ? -1 : 1));

function routePath(url) {
  let p = url.pathname;
  if (p.startsWith(BASE)) p = '/' + p.slice(BASE.length);
  p = p.replace(/\/index\.html$/, '/');
  return p.length > 1 ? p.replace(/\/+$/, '') : '/';
}

async function loadPage(file) {
  return (await importModule(`./${file}`, PAGES.href)).default;
}

async function tryPage(file) {
  try {
    return await loadPage(file);
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

async function matchRoute(url) {
  const path = routePath(url);
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = m[i + 1] != null ? decodeURIComponent(m[i + 1]) : undefined));
    return { Comp: await loadPage(r.file), params, file: r.file };
  }
  // файлові маршрути без явного списку: /about → pages/about.astro | pages/about/index.astro
  const clean = decodeURIComponent(path).replace(/\.\.+/g, '');
  const candidates = clean === '/' ? ['index.astro'] : [`${clean.slice(1)}.astro`, `${clean.slice(1)}/index.astro`];
  for (const file of candidates) {
    const Comp = await tryPage(file);
    if (Comp) return { Comp, params: {}, file };
  }
  return null;
}

function paginate(data, { pageSize = 10, params = {}, props = {} } = {}) {
  const last = Math.max(1, Math.ceil(data.length / pageSize));
  return Array.from({ length: last }, (_, i) => {
    const n = i + 1;
    const start = i * pageSize;
    const end = Math.min(start + pageSize, data.length);
    const href = (p) => (p ? `?page=${p}` : undefined);
    return {
      params: { ...params, page: n === 1 ? undefined : String(n) },
      props: {
        ...props,
        page: {
          data: data.slice(start, end), start, end: end - 1, size: pageSize, total: data.length,
          currentPage: n, lastPage: last,
          url: { current: href(n), prev: href(n > 1 && n - 1), next: href(n < last && n + 1), first: href(1), last: href(last) },
        },
      },
    };
  });
}

const BUILTIN_404 = (path) => `<!doctype html><html lang="uk"><head><title>404</title></head>
<body style="font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-size:4rem;margin:0">404</h1><p>Сторінку <code>${escapeHTML(path)}</code> не знайдено.</p><p><a href="${BASE}">На головну</a></p></div></body></html>`;

async function renderPage(url) {
  const result = { url, params: {}, components: new Set(), locals: {}, cookies: createCookies(), status: 200 };
  let match = await matchRoute(url);
  let props = {};

  if (match?.Comp.getStaticPaths) {
    const paths = (await match.Comp.getStaticPaths({ paginate })).flat();
    const entry = paths.find((p) =>
      Object.keys(match.params).every((k) => String(p.params?.[k] ?? '') === String(match.params[k] ?? '')),
    );
    if (entry) props = entry.props || {};
    else match = null;
  }

  if (!match) {
    result.status = 404;
    const Comp = await tryPage('404.astro');
    if (!Comp) return { html: BUILTIN_404(url.pathname), result };
    match = { Comp, params: {} };
  }

  result.params = match.params;
  const html = await toHTML(renderComponent(result, match.Comp, props, {}));
  return { html, result };
}

/* ------------------------------------------------------------------ */
/* DOM: заміна сторінки                                               */
/* ------------------------------------------------------------------ */

const managedHtmlAttrs = new Set();
const SHELL_TITLE = document.title;
const executedScripts = new Set();

function cloneScript(old) {
  const s = document.createElement('script');
  for (const a of old.attributes) s.setAttribute(a.name, a.value);
  s.textContent = old.textContent;
  return s;
}

async function runInlineScripts(root) {
  for (const old of [...root.querySelectorAll('script')]) {
    const type = old.getAttribute('type');
    if (type && !/^(module|text\/javascript|application\/javascript)$/i.test(type)) continue;
    const s = cloneScript(old);
    const wait = s.src && !s.async && type !== 'module'
      ? new Promise((r) => { s.onload = s.onerror = r; })
      : null;
    old.replaceWith(s);
    if (wait) await wait;
  }
}

const headKey = (el) => {
  const c = el.cloneNode(true);
  c.removeAttribute('data-astro-head');
  return c.outerHTML;
};

async function syncHead(newHead) {
  const keep = new Map();
  for (const el of document.head.children) keep.set(headKey(el), el);
  const wanted = new Set();
  const loading = [];
  for (const el of [...newHead.children]) {
    if (el.tagName === 'TITLE') continue;
    const key = headKey(el);
    wanted.add(key);
    if (keep.has(key)) continue;
    const node = el.tagName === 'SCRIPT' ? cloneScript(el) : document.importNode(el, true);
    node.setAttribute('data-astro-head', '');
    if (node.tagName === 'LINK' && node.rel === 'stylesheet') {
      loading.push(new Promise((r) => { node.onload = node.onerror = r; setTimeout(r, 3000); }));
    }
    document.head.append(node);
  }
  await Promise.all(loading);
  for (const el of [...document.head.querySelectorAll('[data-astro-head]')]) {
    if (!wanted.has(headKey(el))) el.remove();
  }
}

function syncComponentStyles(components) {
  const want = new Map();
  for (const C of components) if (C.styles?.length) want.set(C.cid, C.styles.join('\n'));
  for (const el of [...document.head.querySelectorAll('style[data-astro-style]')]) {
    const cid = el.dataset.astroStyle;
    if (!want.has(cid)) el.remove();
    else if (el.textContent !== want.get(cid)) el.textContent = want.get(cid);
    want.delete(cid);
  }
  for (const [cid, css] of want) {
    const el = document.createElement('style');
    el.dataset.astroStyle = cid;
    el.textContent = css;
    document.head.append(el);
  }
}

async function swap({ html, result }) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  document.dispatchEvent(new CustomEvent('astro:before-swap', { detail: { newDocument: doc, to: result.url } }));

  document.title = doc.title || SHELL_TITLE;
  const root = document.documentElement;
  for (const name of managedHtmlAttrs) if (!doc.documentElement.hasAttribute(name)) root.removeAttribute(name);
  managedHtmlAttrs.clear();
  for (const a of doc.documentElement.attributes) {
    root.setAttribute(a.name, a.value);
    managedHtmlAttrs.add(a.name);
  }

  syncComponentStyles(result.components);
  await syncHead(doc.head);

  const body = document.adoptNode(doc.body);
  document.body.replaceWith(body);
  for (const el of body.querySelectorAll('[data-astro-transition-name]')) {
    el.style.viewTransitionName = el.dataset.astroTransitionName;
  }
  await runInlineScripts(body);
  announce(document.title);
  document.dispatchEvent(new Event('astro:after-swap'));
}

async function runHoistedScripts(components) {
  for (const C of components) {
    for (const [i, s] of (C.scripts || []).entries()) {
      const key = `${C.file}#${i}#${s.src || s.code.length + ':' + s.code.slice(0, 64)}`;
      if (executedScripts.has(key)) continue;
      executedScripts.add(key);
      try {
        if (s.src) {
          await import(new URL(s.src, C.file).href);
        } else {
          const code = s.code.replace(
            /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\2/g,
            (m, pre, q, spec) => {
              if (VIRTUAL[spec]) return `${pre}${q}${import.meta.url}${q}`;
              if (/^(\.{1,2}\/|\/)/.test(spec)) return `${pre}${q}${new URL(spec, C.file).href}${q}`;
              return m;
            },
          );
          const blob = URL.createObjectURL(new Blob([`${code}\n//# sourceURL=${C.file}?script=${i}`], { type: 'text/javascript' }));
          try {
            await import(blob);
          } finally {
            URL.revokeObjectURL(blob);
          }
        }
      } catch (e) {
        console.error(`[astro] помилка в <script> ${C.file}:`, e);
        showError(e);
      }
    }
  }
}

let announcer;
function announce(text) {
  announcer ??= Object.assign(document.createElement('div'), { className: 'astro-route-announcer' });
  announcer.setAttribute('aria-live', 'assertive');
  announcer.setAttribute('aria-atomic', 'true');
  announcer.style.cssText = 'position:absolute;left:0;top:0;clip:rect(0 0 0 0);clip-path:inset(50%);overflow:hidden;white-space:nowrap;width:1px;height:1px';
  document.body.append(announcer);
  announcer.textContent = text;
}

/* ------------------------------------------------------------------ */
/* Помилки                                                            */
/* ------------------------------------------------------------------ */

let overlay;
function showError(err) {
  console.error(err);
  hideError();
  overlay = document.createElement('astro-error-overlay');
  const shadow = overlay.attachShadow({ mode: 'open' });
  const msg = escapeHTML(err?.message || String(err));
  const frame = err?.frame ? `<pre class="frame">${escapeHTML(err.frame)}</pre>` : '';
  const stack = err?.stack && !err.frame ? `<pre class="stack">${escapeHTML(err.stack)}</pre>` : '';
  shadow.innerHTML = `<style>
    :host{position:fixed;inset:0;z-index:2147483647;background:rgba(10,10,20,.72);display:grid;place-items:center;font:14px/1.5 ui-monospace,monospace}
    .box{background:#18181f;color:#eee;max-width:min(900px,94vw);max-height:88vh;overflow:auto;border-radius:12px;border-top:4px solid #ff5470;padding:20px 24px;box-shadow:0 20px 60px #0008}
    h2{margin:0 0 8px;color:#ff7a90;font:600 16px system-ui} pre{white-space:pre-wrap;margin:8px 0}
    .frame{background:#0f0f14;padding:12px;border-radius:8px;color:#ffd479} .stack{opacity:.6;font-size:12px}
    button{float:right;background:#333;color:#fff;border:0;border-radius:6px;padding:4px 10px;cursor:pointer}</style>
    <div class="box"><button>✕</button><h2>${escapeHTML(err?.name || 'Error')}</h2><pre>${msg}</pre>${frame}${stack}</div>`;
  shadow.querySelector('button').onclick = hideError;
  overlay.addEventListener('click', (e) => e.target === overlay && hideError());
  document.documentElement.append(overlay);
}
function hideError() {
  overlay?.remove();
  overlay = null;
}

/* ------------------------------------------------------------------ */
/* Навігація                                                          */
/* ------------------------------------------------------------------ */

let navId = 0;
let currentURL = null;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
export const supportsViewTransitions = typeof document.startViewTransition === 'function';
export const transitionEnabledOnThisPage = () => config.viewTransitions !== false;

function saveScroll() {
  history.replaceState({ ...(history.state || {}), astroScroll: [scrollX, scrollY] }, '');
}

/**
 * Перехід на іншу сторінку без перезавантаження.
 * @param {string} href
 * @param {{history?: 'push'|'replace'|'none', scroll?: [number, number]|false, transition?: boolean}} [opts]
 */
export async function navigate(href, opts = {}) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) {
    location.href = url.href;
    return;
  }
  const mode = opts.history ?? 'push';
  const id = ++navId;
  if (mode !== 'none' && currentURL) saveScroll();
  document.dispatchEvent(new CustomEvent('astro:before-preparation', { detail: { to: url } }));
  document.documentElement.setAttribute('data-astro-loading', '');

  let page;
  try {
    page = await renderPage(url);
  } catch (e) {
    document.documentElement.removeAttribute('data-astro-loading');
    if (e instanceof Redirect) {
      if (e.status === 200) return navigate(e.location, { ...opts, history: mode === 'push' ? 'push' : 'replace' });
      return navigate(e.location, { history: 'replace' });
    }
    if (id === navId) showError(e);
    return;
  }
  if (id !== navId) return; // користувач уже пішов далі
  document.documentElement.removeAttribute('data-astro-loading');

  if (mode === 'push') history.pushState({ astro: true }, '', url.href);
  else if (mode === 'replace') history.replaceState({ ...(history.state || {}), astro: true }, '', url.href);
  currentURL = url;
  hideError();

  const update = async () => {
    await swap(page);
    if (opts.scroll === false) return;
    if (Array.isArray(opts.scroll)) scrollTo(opts.scroll[0], opts.scroll[1]);
    else if (url.hash) document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView();
    else scrollTo(0, 0);
  };

  const animate = opts.transition !== false && config.viewTransitions !== false && supportsViewTransitions && !reducedMotion.matches;
  if (animate) {
    const t = document.startViewTransition(update);
    t.ready.catch(() => {});
    t.finished.catch(() => {});
    await t.updateCallbackDone.catch((e) => showError(e));
  } else {
    await update();
  }

  await runHoistedScripts(page.result.components);
  document.dispatchEvent(new Event('astro:page-load'));
}

function linkFor(target) {
  const a = target?.closest?.('a[href]');
  if (!a) return null;
  if ((a.target && a.target !== '_self') || a.hasAttribute('download') || a.hasAttribute('data-astro-reload')) return null;
  if (/\bexternal\b/.test(a.getAttribute('rel') || '')) return null;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return null;
  if (/\.(?!html?$)[a-z0-9]{1,8}$/i.test(url.pathname)) return null; // файли (pdf, png…) відкриває браузер
  return { a, url };
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const hit = linkFor(e.target);
  if (!hit) return;
  const { url } = hit;
  if (url.pathname === location.pathname && url.search === location.search && url.hash) return; // якір на цій сторінці
  e.preventDefault();
  navigate(url.href);
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (e.defaultPrevented || form.hasAttribute('data-astro-reload')) return;
  const method = (e.submitter?.getAttribute('formmethod') || form.method || 'get').toLowerCase();
  if (method !== 'get') return;
  const url = new URL(e.submitter?.getAttribute('formaction') || form.action, location.href);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  url.search = new URLSearchParams(new FormData(form, e.submitter)).toString();
  navigate(url.href);
});

addEventListener('popstate', (e) => {
  const url = new URL(location.href);
  if (currentURL && url.pathname === currentURL.pathname && url.search === currentURL.search) return; // лише хеш
  navigate(url.href, { history: 'none', scroll: e.state?.astroScroll || [0, 0] });
});

history.scrollRestoration = 'manual';
addEventListener('pagehide', saveScroll);

// Попереднє завантаження сторінок при наведенні
const prefetched = new Set();
export function prefetch(href) {
  const url = new URL(href, location.href);
  if (prefetched.has(url.pathname)) return;
  prefetched.add(url.pathname);
  matchRoute(url).catch(() => prefetched.delete(url.pathname));
}
for (const type of ['pointerover', 'focusin', 'touchstart']) {
  document.addEventListener(type, (e) => {
    const hit = linkFor(e.target);
    if (!hit) return;
    const attr = hit.a.getAttribute('data-astro-prefetch');
    if (attr === 'false' || (config.prefetch === false && attr == null)) return;
    prefetch(hit.url.href);
  }, { passive: true });
}

/* ------------------------------------------------------------------ */
/* Dev: живе оновлення                                                */
/* ------------------------------------------------------------------ */

function connectDevReload() {
  if (!IS_DEV || config.devReload === false || typeof EventSource === 'undefined') return;
  const es = new EventSource(`${BASE}__astro/events`);
  es.addEventListener('change', async (e) => {
    const file = JSON.parse(e.data).file || '';
    if (/\.(astro|json|md|txt)$/.test(file)) {
      for (const k of [...moduleCache.keys()]) if (!/\.(m?js)$/.test(new URL(k).pathname)) moduleCache.delete(k);
      prefetched.clear();
      navigate(location.href, { history: 'none', scroll: [scrollX, scrollY], transition: false });
    } else if (file.endsWith('.css')) {
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const u = new URL(link.href);
        if (u.pathname.endsWith(file)) {
          u.searchParams.set('t', Date.now());
          link.href = u.href;
        }
      }
    } else {
      location.reload();
    }
  });
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) console.info('[astro] dev-сервер без живого оновлення');
  };
}

/* ------------------------------------------------------------------ */
/* Старт                                                              */
/* ------------------------------------------------------------------ */

if (config.serviceWorker !== false && 'serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }).catch((e) => console.warn('[astro] service worker:', e));
}

addEventListener('error', (e) => e.error && IS_DEV && showError(e.error));

window.astro = { navigate, prefetch, config, compile, version: '1.0.0' };
connectDevReload();
// Без await: інакше скрипти сторінки, що імпортують рантайм, чекали б завершення цього модуля
navigate(location.href, { history: 'none', scroll: location.hash ? undefined : false, transition: false });
