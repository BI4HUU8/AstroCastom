/**
 * AstroCastom — компілятор .astro у браузері (чистий JS, без залежностей).
 *
 * .astro-файл:
 *   ---
 *   import Layout from '../layouts/Layout.astro';   // фронтматер: звичайний JS, top-level await
 *   const { title } = Astro.props;
 *   ---
 *   <Layout title={title}>{items.map(i => <li>{i}</li>)}</Layout>
 *   <style>h1 { color: red }</style>                 // scoped CSS
 *   <script>console.log('клієнт')</script>          // виконується один раз
 *
 * compile() повертає тіло async-функції (code), яку рантайм виконує як
 *   new AsyncFunction('$$rt', code)
 * і отримує об'єкт компонента.
 */

const VOID = new Set('area base br col embed hr img input keygen link meta param source track wbr'.split(' '));
// Елементи, яким не додаємо атрибут scoped-стилів
const NO_CID = new Set('head title meta link base script style slot noscript template'.split(' '));
const HELPERS = '$$render, $$component, $$attr, $$spread, $$slot, $$slotValue, $$classList, $$unescape';
const OPERAND = new Set(['a', ')', ']', '"']); // після цих токенів `<` і `/` — оператори
const KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const ID_CHAR = /[\p{L}\p{N}_$]/u;

export class CompileError extends Error {
  constructor(message, { file, source, pos, lineOffset = 0 } = {}) {
    let loc = '';
    let frame = '';
    if (source != null && pos != null) {
      const before = source.slice(0, pos);
      const line = before.split('\n').length;
      const col = pos - before.lastIndexOf('\n');
      loc = `:${line + lineOffset}:${col}`;
      const lines = source.split('\n');
      frame = lines
        .slice(Math.max(0, line - 3), line + 1)
        .map((l, i) => {
          const n = Math.max(0, line - 3) + i + 1;
          return `${n === line ? '>' : ' '} ${String(n + lineOffset).padStart(4)} | ${l}`;
        })
        .join('\n');
    }
    super(`${message}\n    at ${file || '<unknown>'}${loc}`);
    this.name = 'CompileError';
    this.file = file;
    this.frame = frame;
  }
}

export function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36).padStart(7, '0').slice(-7);
}

const escTpl = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

/* ------------------------------------------------------------------ */
/* Парсер шаблону (HTML + {вирази} з розміткою всередині)              */
/* ------------------------------------------------------------------ */

class Parser {
  constructor(src, file, lineOffset) {
    this.src = src;
    this.pos = 0;
    this.file = file;
    this.lineOffset = lineOffset;
  }

  error(msg, pos = this.pos) {
    throw new CompileError(msg, { file: this.file, source: this.src, pos, lineOffset: this.lineOffset });
  }

  skipWs() {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++;
  }

  isTagStart(i) {
    return this.src[i] === '<' && /[A-Za-z>]/.test(this.src[i + 1] || '');
  }

  parseChildren(parentTag, stack) {
    const { src } = this;
    const nodes = [];
    let text = '';
    const flush = () => {
      if (text) nodes.push({ type: 'text', value: text });
      text = '';
    };
    const CLOSE = /<\/\s*([^\s>]*)\s*>/y;
    const NEXT = /[<{]/g;

    while (this.pos < src.length) {
      const c = src[this.pos];
      if (c === '<') {
        if (src.startsWith('<!--', this.pos)) {
          const end = src.indexOf('-->', this.pos + 4);
          const e = end < 0 ? src.length : end + 3;
          text += src.slice(this.pos, e);
          this.pos = e;
          continue;
        }
        if (src[this.pos + 1] === '/') {
          CLOSE.lastIndex = this.pos;
          const m = CLOSE.exec(src);
          if (m) {
            const name = m[1];
            if (parentTag !== null && name === parentTag) {
              flush();
              this.pos += m[0].length;
              return nodes;
            }
            if (stack.includes(name)) {
              // неявне закриття (наприклад, <p> без </p>)
              flush();
              return nodes;
            }
            this.pos += m[0].length; // зайвий закривальний тег — ігноруємо
            continue;
          }
        }
        if (this.isTagStart(this.pos)) {
          flush();
          nodes.push(this.parseElement(stack));
          continue;
        }
      } else if (c === '{') {
        flush();
        nodes.push(this.parseExpression());
        continue;
      }
      NEXT.lastIndex = this.pos + 1;
      const n = NEXT.exec(src);
      const end = n ? n.index : src.length;
      text += src.slice(this.pos, end);
      this.pos = end;
    }
    flush();
    return nodes;
  }

  parseElement(stack) {
    const { src } = this;
    const start = this.pos;
    this.pos++; // '<'
    const NAME = /[^\s/>]*/y;
    NAME.lastIndex = this.pos;
    const name = NAME.exec(src)[0];
    this.pos += name.length;
    const attrs = [];
    let selfClosing = false;

    for (;;) {
      this.skipWs();
      if (this.pos >= src.length) this.error(`Незакритий тег <${name}>`, start);
      if (src.startsWith('/>', this.pos)) {
        this.pos += 2;
        selfClosing = true;
        break;
      }
      if (src[this.pos] === '>') {
        this.pos++;
        break;
      }
      if (src[this.pos] === '{') {
        const expr = this.parseExpression();
        const code = exprCode(expr.parts);
        if (code.trimStart().startsWith('...')) attrs.push({ kind: 'spread', expr });
        else attrs.push({ kind: 'expr', name: code.trim(), expr });
        continue;
      }
      const ANAME = /[^\s=>/"'{]+/y;
      ANAME.lastIndex = this.pos;
      const m = ANAME.exec(src);
      if (!m) {
        this.pos++; // напр. випадковий '/'
        continue;
      }
      const aname = m[0];
      this.pos += aname.length;
      this.skipWs();
      if (src[this.pos] !== '=') {
        attrs.push({ kind: 'bool', name: aname });
        continue;
      }
      this.pos++;
      this.skipWs();
      const q = src[this.pos];
      if (q === '"' || q === "'") {
        const end = src.indexOf(q, this.pos + 1);
        if (end < 0) this.error(`Незакрите значення атрибута ${aname}`);
        attrs.push({ kind: 'static', name: aname, value: src.slice(this.pos + 1, end), quote: q });
        this.pos = end + 1;
      } else if (q === '{') {
        attrs.push({ kind: 'expr', name: aname, expr: this.parseExpression() });
      } else if (q === '`') {
        const s = this.pos;
        const parts = [];
        this.readTemplateLiteral(parts);
        attrs.push({ kind: 'expr', name: aname, expr: { type: 'expression', parts, start: s } });
      } else {
        const UQ = /[^\s>]+/y;
        UQ.lastIndex = this.pos;
        let v = UQ.exec(src)?.[0] ?? '';
        if (v.endsWith('/') && src[this.pos + v.length] === '>') v = v.slice(0, -1);
        this.pos += v.length;
        attrs.push({ kind: 'static', name: aname, value: v, quote: '"' });
      }
    }

    const lower = name.toLowerCase();
    const isComponent = name !== '' && (/^[A-Z]/.test(name) || name.includes('.'));
    const node = { type: 'element', name, lower, attrs, children: [], isComponent, start };

    if (selfClosing || (!isComponent && VOID.has(lower))) {
      node.void = !isComponent && VOID.has(lower);
      return node;
    }

    const raw = (!isComponent && (lower === 'script' || lower === 'style')) || attrs.some((a) => a.name === 'is:raw');
    if (raw) {
      const re = new RegExp(`</${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'ig');
      re.lastIndex = this.pos;
      const m = re.exec(src);
      if (!m) this.error(`Незакритий тег <${name}>`, start);
      node.children = [{ type: 'text', value: src.slice(this.pos, m.index) }];
      node.raw = true;
      this.pos = m.index + m[0].length;
      return node;
    }

    node.children = this.parseChildren(name, [...stack, name]);
    return node;
  }

  parseExpression() {
    const start = this.pos;
    this.pos++; // '{'
    const parts = this.scanCode('}');
    if (this.src[this.pos] !== '}') this.error('Незакритий вираз {…}', start);
    this.pos++;
    return { type: 'expression', parts, start };
  }

  /** Читає JS до endChar на нульовій глибині; розмітку всередині перетворює на вузли. */
  scanCode(endChar) {
    const { src } = this;
    const parts = [];
    let buf = '';
    let depth = 0;
    let prev = '';
    const pushBuf = () => {
      if (buf) parts.push(buf);
      buf = '';
    };

    while (this.pos < src.length) {
      const c = src[this.pos];
      if (depth === 0 && c === endChar) break;

      if (/\s/.test(c)) {
        buf += c;
        this.pos++;
        continue;
      }
      if (c === '/' && src[this.pos + 1] === '/') {
        const e = src.indexOf('\n', this.pos);
        const end = e < 0 ? src.length : e;
        buf += src.slice(this.pos, end);
        this.pos = end;
        continue;
      }
      if (c === '/' && src[this.pos + 1] === '*') {
        const e = src.indexOf('*/', this.pos + 2);
        const end = e < 0 ? src.length : e + 2;
        buf += src.slice(this.pos, end);
        this.pos = end;
        continue;
      }
      if (c === '"' || c === "'") {
        let i = this.pos + 1;
        while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1;
        buf += src.slice(this.pos, i + 1);
        this.pos = i + 1;
        prev = '"';
        continue;
      }
      if (c === '`') {
        pushBuf();
        this.readTemplateLiteral(parts);
        prev = '"';
        continue;
      }
      if (c === '/' && !OPERAND.has(prev)) {
        // regex-літерал
        let i = this.pos + 1;
        let cls = false;
        let ok = false;
        while (i < src.length && src[i] !== '\n') {
          const ch = src[i];
          if (ch === '\\') { i += 2; continue; }
          if (ch === '[') cls = true;
          else if (ch === ']') cls = false;
          else if (ch === '/' && !cls) { ok = true; break; }
          i++;
        }
        if (ok) {
          i++;
          while (/[a-z]/.test(src[i] || '')) i++;
          buf += src.slice(this.pos, i);
          this.pos = i;
          prev = '"';
          continue;
        }
      }
      if (c === '<' && /[A-Za-z>]/.test(src[this.pos + 1] || '') && !OPERAND.has(prev)) {
        pushBuf();
        const nodes = [this.parseElement([])];
        for (;;) {
          const save = this.pos;
          this.skipWs();
          if (this.isTagStart(this.pos)) nodes.push(this.parseElement([]));
          else {
            this.pos = save;
            break;
          }
        }
        parts.push({ markup: nodes });
        prev = ')';
        continue;
      }
      if (ID_CHAR.test(c)) {
        let i = this.pos;
        while (i < src.length && ID_CHAR.test(src[i])) i++;
        const word = src.slice(this.pos, i);
        buf += word;
        this.pos = i;
        prev = KEYWORDS.has(word) ? word : 'a';
        continue;
      }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      prev = c === '>' && buf.endsWith('=') ? '=>' : c;
      buf += c;
      this.pos++;
    }
    pushBuf();
    return parts;
  }

  readTemplateLiteral(parts) {
    const { src } = this;
    let buf = '`';
    this.pos++;
    while (this.pos < src.length && src[this.pos] !== '`') {
      if (src[this.pos] === '\\') {
        buf += src.slice(this.pos, this.pos + 2);
        this.pos += 2;
        continue;
      }
      if (src[this.pos] === '$' && src[this.pos + 1] === '{') {
        parts.push(buf + '${');
        buf = '';
        this.pos += 2;
        parts.push(...this.scanCode('}'));
        if (src[this.pos] !== '}') this.error('Незакритий ${…} у шаблонному рядку');
        this.pos++;
        buf = '}';
        continue;
      }
      buf += src[this.pos++];
    }
    if (this.pos >= src.length) this.error('Незакритий шаблонний рядок');
    this.pos++;
    parts.push(buf + '`');
  }
}

function exprCode(parts) {
  return parts.map((p) => (typeof p === 'string' ? p : '<markup>')).join('');
}

/* ------------------------------------------------------------------ */
/* Scoped CSS                                                         */
/* ------------------------------------------------------------------ */

function matchBrace(str, open) {
  let depth = 0;
  let q = null;
  for (let i = open; i < str.length; i++) {
    const c = str[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return str.length;
}

function splitTop(str, sepTest) {
  const out = [];
  let depth = 0;
  let q = null;
  let last = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && sepTest(c)) {
      out.push(str.slice(last, i));
      last = i + 1;
    }
  }
  out.push(str.slice(last));
  return out;
}

const unglobal = (s) => s.replace(/:global\(((?:[^()]|\([^()]*\))*)\)/g, '$1');

const COMBINATOR = /^[\s>+~]+$/;

/** Додає скоуп до останнього не-:global() складеного селектора: `.a :global(p)` → `.a:where(…) p` */
function scopeSelector(selector, scope) {
  const sel = selector.trim();
  if (!sel) return selector;
  const tokens = [];
  let depth = 0;
  let q = null;
  let cur = '';
  let comb = '';
  for (const c of sel) {
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (depth === 0 && /[\s>+~]/.test(c)) {
      if (cur) tokens.push(cur);
      cur = '';
      comb += c;
      continue;
    }
    if (comb) tokens.push(comb);
    comb = '';
    if (c === '"' || c === "'") q = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    cur += c;
  }
  if (cur) tokens.push(cur);

  let target = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (!COMBINATOR.test(tokens[i]) && !tokens[i].startsWith(':global(') && tokens[i] !== '&') {
      target = i;
      break;
    }
  }
  return tokens
    .map((t, i) => {
      if (COMBINATOR.test(t)) return t.trim() ? ` ${t.trim()} ` : ' ';
      t = unglobal(t);
      if (i !== target) return t;
      const pe = t.search(/::|:(before|after|first-line|first-letter)\b/);
      return pe >= 0 ? t.slice(0, pe) + scope + t.slice(pe) : t + scope;
    })
    .join('');
}

export function scopeCSS(css, cid) {
  const scope = `:where([data-astro-cid-${cid}])`;
  const walk = (str) => {
    let res = '';
    let i = 0;
    while (i < str.length) {
      let j = i;
      let depth = 0;
      let q = null;
      for (; j < str.length; j++) {
        const c = str[j];
        if (q) {
          if (c === '\\') j++;
          else if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") q = c;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (depth === 0 && (c === '{' || c === ';' || c === '}')) break;
      }
      const prelude = str.slice(i, j);
      if (j >= str.length) {
        res += prelude;
        break;
      }
      if (str[j] !== '{') {
        res += prelude + str[j];
        i = j + 1;
        continue;
      }
      const end = matchBrace(str, j);
      const body = str.slice(j + 1, end);
      const p = prelude.trim();
      if (p.startsWith('@')) {
        res += /^@(media|supports|container|layer|document|scope|starting-style)\b/i.test(p)
          ? `${prelude}{${walk(body)}}`
          : `${prelude}{${body}}`;
      } else {
        res += splitTop(prelude, (c) => c === ',').map((s) => scopeSelector(s, scope)).join(', ') + `{${body}}`;
      }
      i = end + 1;
    }
    return res;
  };
  return walk(css.replace(/\/\*[\s\S]*?\*\//g, '')).trim();
}

/* ------------------------------------------------------------------ */
/* Генерація коду                                                     */
/* ------------------------------------------------------------------ */

const hasAttr = (n, name) => n.attrs.some((a) => a.name === name);
const getAttr = (n, name) => n.attrs.find((a) => a.name === name);
const isBlank = (n) => n.type === 'text' && !n.value.trim();

class Codegen {
  constructor(cid) {
    this.cid = cid;
    this.useCid = false;
    this.styles = [];
    this.scripts = [];
  }

  /** Перший прохід: знаходимо стилі, щоб знати, чи потрібен scoped-атрибут. */
  collect(nodes) {
    for (const n of nodes) {
      if (n.type === 'element') {
        if (n.lower === 'style' && !n.isComponent && !hasAttr(n, 'is:inline')) {
          const css = n.children[0]?.value ?? '';
          const global = hasAttr(n, 'is:global');
          if (!global) this.useCid = true;
          this.styles.push(global ? css.trim() : scopeCSS(css, this.cid));
          n.hoisted = true;
        } else if (n.lower === 'script' && !n.isComponent && this.isHoistableScript(n)) {
          const src = getAttr(n, 'src');
          this.scripts.push(src ? { src: src.value } : { code: n.children[0]?.value ?? '' });
          n.hoisted = true;
        }
        this.collect(n.children);
        for (const a of n.attrs) if (a.expr) this.collectParts(a.expr.parts);
      } else if (n.type === 'expression') {
        this.collectParts(n.parts);
      }
    }
  }

  collectParts(parts) {
    for (const p of parts) if (typeof p !== 'string') this.collect(p.markup);
  }

  isHoistableScript(n) {
    // як в Astro: <script> без атрибутів (або лише з src) — обробляється й виконується один раз
    return n.attrs.every((a) => a.name === 'src' && a.kind === 'static');
  }

  nodes(nodes) {
    return nodes.map((n) => this.node(n)).join('');
  }

  node(n) {
    if (n.type === 'text') return escTpl(n.value);
    if (n.type === 'expression') return this.expression(n.parts);
    return this.element(n);
  }

  code(parts) {
    return parts.map((p) => (typeof p === 'string' ? p : `$$render\`${this.nodes(p.markup)}\``)).join('');
  }

  expression(parts) {
    const code = this.code(parts);
    if (!stripComments(code).trim()) return '';
    return `\${(${code}\n)}`;
  }

  element(n) {
    if (n.hoisted) return '';
    if (n.name === '' || n.name === 'Fragment') {
      const html = getAttr(n, 'set:html');
      if (html) return `\${$$unescape((${this.code(html.expr.parts)}\n))}`;
      const text = getAttr(n, 'set:text');
      if (text) return this.expression(text.expr.parts);
      return this.nodes(n.children);
    }
    if (n.isComponent) return this.component(n);
    if (n.lower === 'slot') return this.slot(n);

    let out = `<${n.name}`;
    const classAttr = getAttr(n, 'class');
    const classList = getAttr(n, 'class:list');
    let inner = null;

    for (const a of n.attrs) {
      const name = a.name;
      if (a.kind === 'spread') {
        out += `\${$$spread((${this.code(a.expr.parts).trimStart().slice(3)}\n))}`;
        continue;
      }
      if (/^(client|server|is):/.test(name) || name === 'transition:persist' || name === 'transition:animate' || name === 'define:vars') continue;
      if (name === 'slot' && n.slotTarget) continue;
      if (name === 'set:html') {
        inner = `\${$$unescape((${this.code(a.expr?.parts ?? [JSON.stringify(a.value ?? '')])}\n))}`;
        continue;
      }
      if (name === 'set:text') {
        inner = a.expr ? this.expression(a.expr.parts) : escTpl(a.value ?? '');
        continue;
      }
      if (name === 'class:list' || (name === 'class' && classList)) {
        if (name === 'class') continue;
        const list = this.attrValueCode(a);
        const base = classAttr ? this.attrValueCode(classAttr) : null;
        out += `\${$$attr("class", $$classList(${base ? `[${base}, ${list}]` : list}))}`;
        continue;
      }
      const target = name === 'transition:name' ? 'data-astro-transition-name' : name;
      if (a.kind === 'bool') out += ` ${escTpl(target)}`;
      else if (a.kind === 'static') out += ` ${escTpl(target)}=${a.quote}${escTpl(a.value)}${a.quote}`;
      else out += `\${$$attr(${JSON.stringify(target)}, (${this.code(a.expr.parts)}\n))}`;
    }

    if (this.useCid && !NO_CID.has(n.lower)) out += ` data-astro-cid-${this.cid}`;
    out += '>';
    if (n.void) return out;
    if (inner !== null) out += inner;
    else if (n.raw) out += escTpl(n.children[0]?.value ?? '');
    else out += this.nodes(n.children);
    return `${out}</${n.name}>`;
  }

  attrValueCode(a) {
    if (a.kind === 'static') return JSON.stringify(a.value);
    if (a.kind === 'bool') return 'true';
    return `(${this.code(a.expr.parts)}\n)`;
  }

  slot(n) {
    const nameAttr = getAttr(n, 'name');
    const name = nameAttr ? this.attrValueCode(nameAttr) : '"default"';
    const children = n.children.filter((c) => !isBlank(c));
    const fallback = children.length ? `() => $$render\`${this.nodes(n.children)}\`` : 'null';
    return `\${$$slot($$slots, ${name}, ${fallback})}`;
  }

  component(n) {
    const props = [];
    for (const a of n.attrs) {
      if (a.kind === 'spread') {
        props.push(`...(${this.code(a.expr.parts).trimStart().slice(3)}\n)`);
        continue;
      }
      if (/^(client|server):/.test(a.name) || a.name === 'transition:persist' || a.name === 'slot' || a.name === 'set:html') continue;
      if (a.name === 'class:list') props.push(`"class": $$classList(${this.attrValueCode(a)})`);
      else props.push(`${JSON.stringify(a.name)}: ${this.attrValueCode(a)}`);
    }

    const groups = new Map();
    const add = (key, node) => {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    };
    for (const c of n.children) {
      const s = c.type === 'element' ? getAttr(c, 'slot') : null;
      if (s && c.lower !== 'slot') {
        c.slotTarget = true;
        add(s.kind === 'static' ? JSON.stringify(s.value) : `[(${this.code(s.expr.parts)}\n)]`, c);
      } else if (s) {
        // <slot name="a" slot="b" /> — проброс слоту
        add(s.kind === 'static' ? JSON.stringify(s.value) : `[(${this.code(s.expr.parts)}\n)]`, c);
      } else {
        add('"default"', c);
      }
    }

    const slots = [];
    for (const [key, list] of groups) {
      const meaningful = list.filter((c) => !isBlank(c));
      if (!meaningful.length) continue;
      if (meaningful.length === 1 && meaningful[0].type === 'expression') {
        slots.push(`${key}: (...$$a) => $$slotValue((${this.code(meaningful[0].parts)}\n), $$a)`);
      } else {
        slots.push(`${key}: () => $$render\`${this.nodes(list)}\``);
      }
    }

    return `\${$$component($$result, ${n.name}, ${JSON.stringify(n.name)}, {${props.join(', ')}}, {${slots.join(', ')}})}`;
  }
}

/* ------------------------------------------------------------------ */
/* Фронтматер                                                         */
/* ------------------------------------------------------------------ */

/** Індекс закривальної дужки для відкривальної на позиції open (з урахуванням рядків і коментарів). */
function matchBracket(src, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const stack = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1;
      continue;
    }
    if (c === '`') {
      i++;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') i++;
        else if (src[i] === '$' && src[i + 1] === '{') i = matchBracket(src, i + 1);
        i++;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return src.length;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i <= 0) return src.length;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === ')' || c === '}' || c === ']') {
      stack.pop();
      if (!stack.length) return i;
    }
  }
  return src.length;
}

function extractBlock(code, regex) {
  const m = regex.exec(code);
  if (!m) return { code, block: null };
  let i = m.index + m[0].length;
  // аргументи функції (можуть містити деструктуризацію з { })
  const paren = code.indexOf('(', i - 1);
  if (paren >= 0 && paren <= i) i = matchBracket(code, paren) + 1;
  const brace = code.indexOf('{', i);
  if (brace < 0) return { code, block: null };
  const end = matchBracket(code, brace);
  return {
    block: code.slice(m.index, end + 1),
    code: code.slice(0, m.index) + code.slice(end + 1),
  };
}

function transformImportClause(clause, id) {
  const out = [];
  let rest = clause.trim();
  const braces = rest.match(/\{([\s\S]*)\}/);
  if (braces) {
    const named = braces[1]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('type '))
      .map((s) => s.replace(/^(\S+)\s+as\s+(\S+)$/, '$1: $2'));
    if (named.length) out.push(`const { ${named.join(', ')} } = ${id};`);
    rest = rest.replace(braces[0], '');
  }
  for (const part of rest.split(',').map((s) => s.trim()).filter(Boolean)) {
    const ns = part.match(/^\*\s+as\s+(\S+)$/);
    if (ns) out.push(`const ${ns[1]} = ${id};`);
    else out.push(`const ${part} = ${id}.default;`);
  }
  return out;
}

function transformFrontmatter(fm) {
  let code = fm;

  // TypeScript-«світло»: прибираємо interface/type, щоб працювали шаблони з документації
  for (let guard = 0; guard < 50; guard++) {
    const r = extractBlock(code, /^[ \t]*(?:export\s+)?interface\s+[\w$]+[^{\n]*/m);
    if (!r.block) break;
    code = r.code;
  }
  code = code.replace(/^[ \t]*(?:export\s+)?type\s+[\w$]+\s*=[^;\n]*;?/gm, '');

  // getStaticPaths виконується окремо від рендера
  let gsp = null;
  let r = extractBlock(code, /export\s+(?:async\s+)?function\s+getStaticPaths\s*(?=\()/);
  if (r.block) {
    gsp = r.block.replace(/^export\s+/, '');
    code = r.code;
  } else {
    const m = /export\s+const\s+getStaticPaths\s*=\s*/.exec(code);
    if (m) {
      const arrow = code.indexOf('=>', m.index);
      const brace = code.indexOf('{', arrow);
      if (arrow > 0 && brace > 0) {
        const end = matchBracket(code, brace);
        gsp = code.slice(m.index, end + 1).replace(/^export\s+const\s+getStaticPaths/, 'const getStaticPaths');
        code = code.slice(0, m.index) + code.slice(end + 1);
      }
    }
  }

  // статичні імпорти → паралельні завантаження на рівні модуля
  const imports = [];
  code = code.replace(
    /^[ \t]*import\s+(?!\()(type\s+)?(?:([\w$*{}\s,]+?)\s+from\s+)?(["'])([^"']+)\3[ \t]*;?/gm,
    (_, type, clause, _q, spec) => {
      if (!type) imports.push({ clause, spec });
      return '';
    },
  );

  const fix = (s) =>
    s
      .replace(/\bimport\s*\(/g, '$$$$import(')
      .replace(/\bimport\.meta\b/g, '$$$$importMeta')
      .replace(/^([ \t]*)export\s+(?=(?:const|let|var|function|async|class)\b)/gm, '$1');

  return { code: fix(code), gsp: gsp && fix(gsp), imports };
}

/* ------------------------------------------------------------------ */
/* Публічний API                                                      */
/* ------------------------------------------------------------------ */

export function compile(source, { file = 'Component.astro' } = {}) {
  source = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let frontmatter = '';
  let template = source;
  let lineOffset = 0;

  const fmMatch = /^\s*---[ \t]*\n/.exec(source);
  if (fmMatch) {
    const close = /\n---[ \t]*(\n|$)/g;
    close.lastIndex = fmMatch[0].length - 1;
    const end = close.exec(source);
    if (!end) throw new CompileError('Незакритий фронтматер (---)', { file, source, pos: fmMatch.index });
    frontmatter = source.slice(fmMatch[0].length, end.index + 1);
    template = source.slice(end.index + end[0].length);
    lineOffset = source.slice(0, end.index + end[0].length).split('\n').length - 1;
  }

  const name = (file.split('/').pop() || 'Component').replace(/\.astro$/, '').replace(/[^\w$]/g, '_');
  const cid = hash(file.replace(/^[a-z]+:\/\/[^/]+/i, ''));

  const parser = new Parser(template, file, lineOffset);
  const ast = parser.parseChildren(null, []);
  const gen = new Codegen(cid);
  gen.collect(ast);
  const tpl = gen.nodes(ast);

  const fm = transformFrontmatter(frontmatter);
  const lines = [
    `const { ${HELPERS} } = $$rt.h;`,
    `const $$file = ${JSON.stringify(file)};`,
    `const $$import = (s) => $$rt.import(s, $$file);`,
    `const $$importMeta = { url: $$file, env: $$rt.env };`,
  ];
  if (fm.imports.length) {
    const ids = fm.imports.map((_, i) => `$$m${i}`);
    lines.push(`const [${ids.join(', ')}] = await Promise.all([${fm.imports.map((im) => `$$import(${JSON.stringify(im.spec)})`).join(', ')}]);`);
    fm.imports.forEach((im, i) => {
      if (im.clause) lines.push(...transformImportClause(im.clause, ids[i]));
    });
  }
  if (fm.gsp) lines.push(fm.gsp);
  lines.push(
    `return $$rt.createComponent({`,
    `  file: $$file, name: ${JSON.stringify(name)}, cid: ${JSON.stringify(cid)},`,
    `  styles: ${JSON.stringify(gen.styles.filter(Boolean))},`,
    `  scripts: ${JSON.stringify(gen.scripts)},`,
    `  getStaticPaths: ${fm.gsp ? 'getStaticPaths' : 'undefined'},`,
    `  async render($$result, Astro, $$props, $$slots) {`,
    fm.code,
    `    return $$render\`${tpl}\`;`,
    `  },`,
    `});`,
    `//# sourceURL=${file}`,
  );

  return { code: lines.join('\n'), cid, name, styles: gen.styles, scripts: gen.scripts };
}
