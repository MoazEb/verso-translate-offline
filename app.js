'use strict';
/* ============================================================================
   VERSO - translation bench for a local 4B model.
   app.js: state, language pickers, streaming client, prompts, run engine,
   document mode, glossary, memory, log, settings and all the wiring.
   No frameworks, no network except the Ollama server you point it at.
   ========================================================================== */

const $ = (id) => document.getElementById(id);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const pad = (n) => String(n).padStart(2, '0');

/* ---------------------------------------------------------------- storage */
const LS = {
  settings: 'verso.settings.v2',
  history:  'verso.history.v2',
  glossary: 'verso.glossary.v2',
  memory:   'verso.memory.v2',
  log:      'verso.log.v2',
  theme:    'verso.theme.v2'
};
function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return (v && typeof v === 'object') ? v : fallback;
  } catch (e) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
}

const DEFAULTS = {
  host: 'http://127.0.0.1:11435',
  model: '', dmodel: '', temp: 0, ctx: 8192, maxtok: '', keep: '30m',
  tone: '', warm: false, unload: true, autodetect: true,
  from: 'en', to: 'ar-EG', theme: '', voice: 'auto', rate: 1
};
const S = Object.assign({}, DEFAULTS, load(LS.settings, {}));
let HIST = load(LS.history, []);
let GLOSS = load(LS.glossary, []);
let TM = load(LS.memory, {});
let LOG = load(LS.log, []);
if (!Array.isArray(HIST)) HIST = [];
if (!Array.isArray(GLOSS)) GLOSS = [];
if (!Array.isArray(LOG)) LOG = [];
if (!TM || typeof TM !== 'object' || Array.isArray(TM)) TM = {};

function saveSettings() { store(LS.settings, S); }
function saveHistory() { store(LS.history, HIST.slice(0, 80)); }
function saveGloss() { store(LS.glossary, GLOSS); }
function saveMemory() { store(LS.memory, TM); }
function saveLog() { store(LS.log, LOG.slice(0, 60)); }

/* ---------------------------------------------------------------- generic ui */
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function esc(t) {
  return String(t == null ? '' : t).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function download(name, text, mime) {
  const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('saved ' + name);
}
function copyText(text) {
  const done = () => toast('copied to the clipboard');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => legacyCopy(text, done));
  } else legacyCopy(text, done);
}
function legacyCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); }
  catch (e) { toast('copy failed - select the text manually'); }
  ta.remove();
}
function fmt(n) { return Number(n).toLocaleString('en-US'); }
function secs(ms) {
  if (!ms) return '-';
  const s = ms / 1000;
  return s < 10 ? s.toFixed(1) + 's' : Math.round(s) + 's';
}
function ago(ts) {
  const d = (Date.now() - ts) / 1000;
  if (d < 90) return 'just now';
  if (d < 3600) return Math.round(d / 60) + ' min ago';
  if (d < 86400) return Math.round(d / 3600) + ' h ago';
  return Math.round(d / 86400) + ' d ago';
}
function stamp(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '-' +
    pad(d.getHours()) + pad(d.getMinutes());
}

/* ---------------------------------------------------------------- theme */
function themeNow() {
  return S.theme || (matchMedia('(prefers-color-scheme:dark)').matches ? 'ink' : 'paper');
}
function applyTheme() {
  const t = themeNow();
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'ink' ? '#141310' : '#f1ece1');
}

/* ---------------------------------------------------------------- languages */
const byExact = new Map(), byLowerName = new Map(), byLowerCode = new Map();
for (const e of LANGS) {
  byExact.set(e.c.toLowerCase(), e);
  if (!byLowerName.has(e.n.toLowerCase())) byLowerName.set(e.n.toLowerCase(), e);
  byLowerCode.set(e.c.toLowerCase(), e);
}
const ARABIC = LANGS.filter((e) => /^ar(-|$)/.test(e.c));

function lbl(e) { return e.n + ' (' + e.c + ')'; }

function resolveLang(raw) {
  let q = String(raw == null ? '' : raw).trim();
  if (!q) throw new Error('pick a language first');
  q = q.replace(/\s+/g, ' ');
  const low = q.toLowerCase();
  if (byExact.has(low)) return byExact.get(low);
  if (byLowerName.has(low)) return byLowerName.get(low);
  const inner = low.match(/\(([^)]+)\)\s*$/);
  if (inner && byLowerCode.has(inner[1])) return byLowerCode.get(inner[1]);
  if (ALIAS[low] && byLowerCode.has(ALIAS[low])) return byLowerCode.get(ALIAS[low]);
  if (byLowerCode.has(low)) return byLowerCode.get(low);
  const bare = low.replace(/\([^)]*\)/g, '').replace(/\b(language|dialect)\b/g, '').trim();
  if (byLowerName.has(bare)) return byLowerName.get(bare);
  for (const [name, e] of byLowerName) {
    if (name === bare) return e;
  }
  for (const e of LANGS) {
    if (e.n.toLowerCase().startsWith(bare) || e.c.toLowerCase() === bare) return e;
  }
  throw new Error('unknown language: ' + q);
}

function langFont(code) {
  return /^(ar|fa|ur|ps|sd|ug|he|iw|yi)\b/i.test(code) ? 'rtl' : 'ltr';
}

function makeCombo(prefix, getCode, setCode) {
  const input = $(prefix + 'Input'), menu = $(prefix + 'Menu');
  let items = [], active = -1, open = false;

  function draw(list) {
    items = list;
    active = list.length ? 0 : -1;
    menu.innerHTML = list.map((e, i) =>
      '<div class="opt" role="option" data-i="' + i + '" aria-selected="' + (i === active) + '">' +
        '<span class="code">' + esc(e.c) + '</span>' +
        '<span class="name">' + esc(e.n) + '</span>' +
      '</div>').join('') || '<div class="empty">no language matches</div>';
    menu.hidden = false;
    open = true;
    input.setAttribute('aria-expanded', 'true');
    const first = menu.querySelector('.opt');
    if (first) first.scrollIntoView({ block: 'nearest' });
  }
  function close() {
    menu.hidden = true; open = false; items = [];
    input.setAttribute('aria-expanded', 'false');
  }
  function highlight(i) {
    if (!items.length) return;
    active = (i + items.length) % items.length;
    $$('.opt', menu).forEach((n, k) => {
      n.setAttribute('aria-selected', String(k === active));
      if (k === active) n.scrollIntoView({ block: 'nearest' });
    });
  }
  function pick(e) {
    setCode(e.c);
    input.value = lbl(e);
    close();
    onComboPick();
  }
  function filter() {
    const q = input.value.trim().toLowerCase();
    if (!q) { draw(LANGS.slice(0, 60)); return; }
    const starts = [], has = [];
    for (const e of LANGS) {
      const n = e.n.toLowerCase(), c = e.c.toLowerCase();
      if (c === q || n === q) { starts.unshift(e); continue; }
      if (n.startsWith(q) || c.startsWith(q)) starts.push(e);
      else if (n.indexOf(q) >= 0 || c.indexOf(q) >= 0) has.push(e);
    }
    draw(starts.concat(has).slice(0, 80));
  }
  let onComboPick = () => {};

  input.addEventListener('focus', () => { input.select(); filter(); });
  input.addEventListener('input', filter);
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); if (!open) filter(); else highlight(active + 1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); if (!open) filter(); else highlight(active - 1); }
    else if (ev.key === 'Enter') {
      if (open && items[active]) { ev.preventDefault(); ev.stopPropagation(); pick(items[active]); }
    } else if (ev.key === 'Escape') { close(); ev.stopPropagation(); }
    else if (ev.key === 'Tab') { close(); }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      close();
      try { const e = resolveLang(input.value); setCode(e.c); input.value = lbl(e); syncDir(); }
      catch (err) { const e = byCode(getCode()); input.value = e ? lbl(e) : input.value; syncDir(); }
    }, 170);
  });
  menu.addEventListener('mousedown', (ev) => {
    const opt = ev.target.closest('.opt');
    if (!opt) return;
    ev.preventDefault();
    pick(items[Number(opt.dataset.i)]);
  });
  menu.addEventListener('mousemove', (ev) => {
    const opt = ev.target.closest('.opt');
    if (opt && Number(opt.dataset.i) !== active) highlight(Number(opt.dataset.i));
  });

  function sync() {
    const e = byCode(getCode());
    input.value = e ? lbl(e) : '';
  }
  function onPick(fn) { onComboPick = fn; }
  return { sync, close, onPick, filter, open: () => { input.focus(); filter(); } };
}
function byCode(code) {
  for (const e of LANGS) if (e.c === code) return e;
  return null;
}

/* ---------------------------------------------------------------- markdown */
function inlineMd(t) {
  return esc(t)
    .replace(/\x60([^\x60]+)\x60/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(\[])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/(^|[\s(\[])_([^_\n]+)_/g, '$1<i>$2</i>');
}
function renderMd(src, rtl) {
  const lines = String(src || '').split(/\r?\n/);
  const html = [];
  let list = null;
  const closeList = () => {
    if (list) { html.push('</' + list + '>'); list = null; }
  };
  const openList = (kind, start) => {
    if (list === kind) return;
    closeList();
    html.push('<' + kind + (start ? ' start="' + start + '"' : '') + '>');
    list = kind;
  };
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) { closeList(); continue; }
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
      closeList();
      const lv = Math.min(m[1].length + 2, 6);
      html.push('<h' + lv + ' dir="auto">' + inlineMd(m[2]) + '</h' + lv + '>');
      continue;
    }
    if (/^([-*_])\1{2,}$/.test(l)) { closeList(); html.push('<hr>'); continue; }
    if (/^>\s?/.test(l)) {
      closeList();
      html.push('<blockquote dir="auto">' + inlineMd(l.replace(/^>\s?/, '')) + '</blockquote>');
      continue;
    }
    if ((m = l.match(/^[-*\u2022]\s+(.*)$/))) {
      openList('ul');
      html.push('<li dir="auto">' + inlineMd(m[1]) + '</li>');
      continue;
    }
    if ((m = l.match(/^(\d{1,3})[.)]\s+(.*)$/))) {
      openList('ol', m[1]);
      html.push('<li dir="auto">' + inlineMd(m[2]) + '</li>');
      continue;
    }
    closeList();
    html.push('<p dir="auto">' + inlineMd(l) + '</p>');
  }
  closeList();
  return html.join('') || '<span class="ph">(empty)</span>';
}

/* ---------------------------------------------------------------- api */
function apiBase() {
  return String(S.host || '').replace(/\/+$/, '');
}
async function getJson(path) {
  const r = await fetch(apiBase() + path, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' on ' + path);
  return r.json();
}
async function listModels() {
  const data = await getJson('/api/tags');
  return (data.models || []).map((m) => m.name).sort();
}
async function loadedModels() {
  const data = await getJson('/api/ps');
  return (data.models || []).map((m) => ({ name: m.name, vram: m.size_vram || 0, ctx: m.context_length || 0 }));
}
async function unloadModel(name) {
  try {
    await fetch(apiBase() + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, prompt: '', keep_alive: 0, stream: false })
    });
  } catch (e) { /* not fatal */ }
}

/* Streaming chat. Resolves { text, stats } where stats carries the done frame. */
async function chat(o) {
  STALLED = false;
  const body = {
    model: o.model,
    messages: o.messages,
    stream: true,
    options: o.options || {},
    keep_alive: o.keepAlive === undefined ? (S.warm ? -1 : (S.keep || '30m')) : o.keepAlive
  };
  if (/qwen/i.test(o.model)) body.think = false;
  if (o.format) body.format = o.format;

  const t0 = performance.now();
  // A cold model is read from disk and pushed into the GPU before the first byte - several
  // minutes on a laptop with no page cache. Only a long silence AFTER that means "hung".
  let last = t0;
  const ac = new AbortController();
  if (o.signal) o.signal.addEventListener('abort', () => ac.abort(), { once: true });
  const guard = setInterval(() => {
    const cold = last === t0 && performance.now() - t0 < 600000;
    if (!cold && performance.now() - last > 45000) { STALLED = true; ac.abort(); toast('the model went quiet for 45 s - run stopped'); }
  }, 5000);
  const r = await fetch(apiBase() + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: ac.signal
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    throw new Error('HTTP ' + r.status + ' ' + detail.slice(0, 200));
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', text = '', stats = null;
  try {
    while (true) {
      const cp = await reader.read();
      if (cp.done) break;
      last = performance.now();
      buf += dec.decode(cp.value, { stream: true });
      let cut;
      while ((cut = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, cut).trim();
        buf = buf.slice(cut + 1);
        if (!line) continue;
        let o2;
        try { o2 = JSON.parse(line); } catch (e) { continue; }
        if (o2.error) throw new Error(o2.error);
        if (o2.message && o2.message.content) {
          text += o2.message.content;
          if (o.onToken) o.onToken(text, o2.message);
        }
        if (o2.done) stats = o2;
      }
    }
  } finally { clearInterval(guard); }
  return { text: text, stats: stats };
}

/* ---------------------------------------------------------------- prompts */
function systemPrompt(a, b, note) {
  const tone = TONES[S.tone] ? ' ' + TONES[S.tone].clause : '';
  return 'You are a professional ' + a.n + ' to ' + b.n + ' translator.' + tone +
    ' Produce only the ' + b.n + ' translation, without any additional explanations or commentary. ' +
    (note ? note + ' ' : '') +
    'Please translate the following ' + a.n + ' text into ' + b.n + ':';
}
function defPrompt(b) {
  return 'You are a dictionary assistant for ' + b.n + '. Explain the word or phrase the ' +
    'user gives, entirely in ' + b.n + '. Reply in at most four short lines: the ' + b.n +
    ' equivalent of the term, its meaning, its part of speech between parentheses, and one ' +
    'natural example sentence. If the term already is ' + b.n + ', define it anyway.';
}
/* A tone clause lives inside the instruction sentence, never as a second paragraph:
   translategemma-4b-fast renders every message through TEMPLATE {{ .Prompt }}, so a
   stray line after the instruction is read as text to translate. */
const TONES = {
  formal: { clause: 'Use a formal, literary register, with precise vocabulary rather than casual phrasing.' },
  neutral: { clause: 'Use a plain, neutral register, with no slang and no ornament.' },
  colloquial: { clause: 'Use a colloquial register, the way people actually speak, rather than written forms.' },
  short: { clause: 'Be concise: use fewer words than the original while keeping the meaning.' }
};
/* The glossary cannot ride along in the prompt for the same reason: an appended
   "Glossary - these renderings are not negotiable: ..." came back translated inside
   the answer. Each term is swapped for a numbered placeholder before the request and
   put back afterwards, so it works with any model, any language and any template. */
function glossRows() {
  return GLOSS.filter((g) => g && g.a && (g.b || g.pin)).slice(0, 60);
}
function glossProtect(text) {
  const rows = glossRows();
  const done = [];
  let out = String(text == null ? '' : text);
  if (!rows.length) return { text: out, done: done };
  for (const g of rows) {
    const needle = String(g.a).trim();
    if (!needle) continue;
    const token = 'ZQ' + (done.length + 1) + 'X';   /* measured to survive translation */
    let hit = false;
    if (/^[\x20-\x7E]+$/.test(needle)) {
      const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      const found = out.match(re);
      hit = !!found;
      if (hit) out = out.replace(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), token);
    } else if (out.indexOf(needle) >= 0) {
      hit = true;
      out = out.split(needle).join(token);
    }
    if (hit) done.push({ token: token, to: g.pin ? needle : (String(g.b || needle).trim() || needle) });
  }
  return { text: out, done: done };
}
function glossRestore(text, done) {
  let out = String(text == null ? '' : text);
  if (!done || !done.length) return out;
  for (const d of done) {
    out = out.split(d.token).join(d.to);
    out = out.split(d.token.toLowerCase()).join(d.to);
  }
  return out;
}
/* The model sometimes drops a tag instead of keeping it. Say so rather than shipping a
   translation that silently ignores the glossary. */
function glossCheck(text, done) {
  if (!done || !done.length) return [];
  const have = String(text == null ? '' : text);
  return done.map((d) => d.to).filter((t) => t && have.indexOf(t) < 0);
}

/* ---------------------------------------------------------------- text maths */
const CHARS_PER_TOKEN = 2.6;
const approxTokens = (s) => Math.ceil(String(s || '').length / CHARS_PER_TOKEN);
function normalize(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
function glossSignature() {
  return hashStr(GLOSS.map((g) => g.a + '>' + (g.pin ? '=' : g.b)).join('|'));
}
function tmKey(mode, from, to, text) {
  return [mode, from, to, S.tone || '-', glossSignature(), hashStr(normalize(text))].join('|');
}
function tail(s, n) {
  s = String(s || '').trim();
  if (s.length <= n) return s;
  const cut = s.slice(-n);
  const dot = cut.search(/[.!?\u061F\u3002\n]/);
  return dot >= 0 ? cut.slice(dot + 1).trim() : cut;
}

/* split into sentences, then pack into passages of at most maxChars */
function splitSentences(t) {
  if (window.Intl && Intl.Segmenter) {
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: 'sentence' });
      const out = [];
      for (const s of seg.segment(t)) out.push(s.segment);
      if (out.length) return out;
    } catch (e) { /* fall through */ }
  }
  return t.split(/(?<=[.!?\u061F\u3002\uFF01\uFF1F])\s+/);
}
function chunkText(text, maxChars) {
  maxChars = Math.max(400, maxChars || 3200);
  const chunks = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) chunks.push(cur.replace(/\s+$/, ''));
    cur = '';
  };
  for (const para of String(text).split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= maxChars) {
      if (cur && cur.length + p.length + 2 > maxChars) push();
      cur += (cur ? '\n\n' : '') + p;
      continue;
    }
    for (const s of splitSentences(p)) {
      let piece = s;
      while (piece.length > maxChars) {
        let cut = piece.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.5) cut = maxChars;
        if (cur && cur.length + cut + 1 > maxChars) push();
        cur += (cur ? ' ' : '') + piece.slice(0, cut).trim();
        push();
        piece = piece.slice(cut).trim();
      }
      if (!piece) continue;
      if (cur && cur.length + piece.length + 1 > maxChars) push();
      cur += (cur ? ' ' : '') + piece;
    }
  }
  push();
  return chunks.length ? chunks : [''];
}

/* crude but honest language guess: script first, then function words */
const STOP = {
  en: 'the a an and of to in is are was were for with that this it on as be by from at or not have has you your i we they he she'.split(' '),
  es: 'el la los las de que y en un una es por para con no se su al lo como mas pero sus le ya muy'.split(' '),
  fr: 'le la les des de et un une est que pour dans par sur pas au aux ce il elle nous vous sont avec plus ne'.split(' '),
  de: 'der die das und ist nicht ein eine zu den von mit sich des auf fur im dem auch es an werden aus er sie'.split(' '),
  it: 'il lo la gli le di che e un una per con non del della sono come piu ma anche si'.split(' '),
  pt: 'o a os as de que e um uma para com nao do da em por mais como se seu sua'.split(' '),
  nl: 'de het een en van is dat niet op te zijn voor met die in er aan ook als bij'.split(' '),
  tr: 'bir ve bu da de icin ile cok daha gibi olarak ne var yok ama ki'.split(' '),
  id: 'yang dan ini itu dengan untuk tidak dari dalam akan pada juga saya kami dia bisa ada'.split(' '),
  pl: 'i w nie na sie z do to jest ze jak co tak ale po od za przez dla oraz'.split(' '),
  ro: 'si de la in cu pe un o este nu care din ce mai pentru se'.split(' '),
  sv: 'och att det som en ett ar jag inte har vi till for med den pa av'.split(' '),
  da: 'og at det er en et jeg ikke har vi til for med den pa af som'.split(' '),
  fi: 'ja on ei se et han oli mutta kun niin tai joka sen'.split(' '),
  cs: 'a v se na je ze to by si ale jak pro za do s ktery'.split(' '),
  vi: 'va cua la co khong duoc nhung trong mot nguoi cho nay'.split(' ')
};
const SCRIPTS = [
  [/[\u0400-\u04FF]/, 'ru'], [/[\u0370-\u03FF]/, 'el'], [/[\u0590-\u05FF]/, 'he'],
  [/[\u0600-\u06FF]/, 'ar'], [/[\u0900-\u097F]/, 'hi'], [/[\u0980-\u09FF]/, 'bn'],
  [/[\u0A80-\u0AFF]/, 'gu'], [/[\u0B80-\u0BFF]/, 'ta'], [/[\u0C00-\u0C7F]/, 'te'],
  [/[\u0C80-\u0CFF]/, 'kn'], [/[\u0D00-\u0D7F]/, 'ml'], [/[\u0E00-\u0E7F]/, 'th'],
  [/[\u0E80-\u0EFF]/, 'lo'], [/[\u1000-\u109F]/, 'my'], [/[\u10A0-\u10FF]/, 'ka'],
  [/[\u0530-\u058F]/, 'hy'], [/[\u1200-\u137F]/, 'am'], [/[\u0D80-\u0DFF]/, 'si'],
  [/[\u1780-\u17FF]/, 'km'], [/[\u1100-\u11FF\uAC00-\uD7AF]/, 'ko'],
  [/[\u3040-\u30FF]/, 'ja'], [/[\u4E00-\u9FFF]/, 'zh']
];
function detectLang(text) {
  const t = String(text || '');
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (!letters) return null;
  for (const [re, code] of SCRIPTS) {
    const hits = (t.match(new RegExp(re.source, 'gu')) || []).length;
    if (hits / letters > 0.35) {
      if (code === 'ar') {
        if (/[\u0679\u0688\u0691\u06BA\u06BE\u06D2]/.test(t)) return 'ur';
        if (/[\u067E\u0686\u0698\u06AF]/.test(t)) return 'fa';
      }
      return code;
    }
  }
  const words = t.toLowerCase().match(/\p{L}+/gu) || [];
  if (!words.length) return null;
  const set = new Set(words);
  let best = null, bestScore = 0;
  for (const code in STOP) {
    let hits = 0;
    for (const w of STOP[code]) if (set.has(w)) hits++;
    const score = hits / STOP[code].length;
    if (score > bestScore) { bestScore = score; best = code; }
  }
  return bestScore >= 0.16 ? best : null;
}

/* ---------------------------------------------------------------- subtitles */
function parseSrt(text, vtt) {
  const blocks = String(text).replace(/\r/g, '').split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    if (!vtt && /^WEBVTT/.test(lines[0])) continue;
    const ti = lines.findIndex((l) => l.indexOf('-->') > 0);
    if (ti < 0) continue;
    const m = lines[ti].match(/(\S+)\s*-->\s*(\S+)/);
    if (!m) continue;
    cues.push({ t0: m[1], t1: m[2], text: lines.slice(ti + 1).join('\n') });
  }
  return cues;
}
function parseDoc(name, text) {
  const lower = name.toLowerCase();
  if (/\.srt$/.test(lower)) return { kind: 'srt', segs: parseSrt(text, false) };
  if (/\.vtt$/.test(lower)) return { kind: 'vtt', segs: parseSrt(text, true) };
  const segs = String(text).replace(/\r/g, '').split(/\n{2,}/)
    .map((p) => p.trim()).filter(Boolean)
    .map((p) => ({ t0: '', t1: '', text: p }));
  return { kind: 'txt', segs: segs };
}
function buildSrt(segs, vtt) {
  return segs.map((s, i) => {
    const times = (s.t0 && s.t1)
      ? s.t0 + ' --> ' + s.t1
      : '00:00:00,000 --> 00:00:00,000';
    const out = vtt ? (i === 0 ? 'WEBVTT\n\n' : '') : (i + 1) + '\n';
    return out + times + '\n' + (s.out || s.text) + '\n';
  }).join('\n');
}

/* ---------------------------------------------------------------- memory */
function memGet(key) {
  const e = TM[key];
  return e && e.o ? e : null;
}
function memPut(key, out, meta) {
  TM[key] = { o: out, ts: Date.now(), m: meta || '' };
  const keys = Object.keys(TM);
  if (keys.length > 300) {
    keys.sort((a, b) => (TM[a].ts || 0) - (TM[b].ts || 0))
      .slice(0, keys.length - 300).forEach((k) => delete TM[k]);
  }
  saveMemory();
}

/* ---------------------------------------------------------------- run state */
let busy = false, AC = null, userStop = false, RAW = '', LAST = null;
let STALLED = false;   /* the stream went quiet and the watchdog aborted it */
let OUT = '', curText = '';
let paintAt = 0;
const MEAN = { token: 0, ctrl: null, busy: false, open: true, source: '', groups: [] };

function setState(txt, cls) {
  $('state').textContent = txt;
  const rail = $('rail');
  rail.classList.toggle('run', cls === 'run');
  $('statusText').textContent = txt;
  const st = $('status');
  st.classList.remove('ok', 'err', 'busy');
  if (cls === 'run') st.classList.add('busy');
  else if (cls === 'err') st.classList.add('err');
  else if (cls === 'ok') st.classList.add('ok');
}
function sheetState(s) { $('sheet').dataset.state = s; }
function setActions(on) {
  ['copy', 'exportBtn', 'raw', 'verifyBtn', 'speak', 'toInput', 'retry'].forEach((id) => {
    $(id).disabled = !on;
  });
  $('run').disabled = false;
}
function paint(html) {
  $('out').innerHTML = html;
}
function setResult(text, opts) {
  RAW = text || '';
  const t = opts || {};
  const rtl = t.rtl != null ? t.rtl : (langFont(S.to) === 'rtl');
  const box = $('out');
  box.classList.toggle('rtl', rtl);
  box.setAttribute('dir', rtl ? 'rtl' : 'ltr');
  if (!RAW) {
    box.innerHTML = '<span class="ph">The proof lands here, set in the target language. ' +
      'Bold, lists and quotations keep their shape; Arabic runs right to left.</span>';
    setActions(false);
    return;
  }
  box.innerHTML = renderMd(RAW, rtl);
  setActions(true);
  if (!t.keepScroll) {
    const w = $('sheet').parentNode;
    if (w) w.scrollTop = 0;
  }
}
function paintStream(full) {
  const now = performance.now();
  curText = full;
  if (now - paintAt < 90) return;
  paintAt = now;
  setResult(full, { keepScroll: true });
  const wrap = $('sheet').parentNode;
  if (wrap) wrap.scrollTop = wrap.scrollHeight;
}
function updateCounts() {
  const text = $('src').value;
  const mode = document.body.dataset.mode || 'tr';
  const n = text.length;
  const rb = $('readSrc');
  if (rb) rb.disabled = mode === 'doc' || !text.trim();
  $('count').textContent = fmt(n) + (n === 1 ? ' character' : ' characters');
  const info = $('chunkInfo');
  info.className = 'meta';
  if (mode === 'doc') { info.textContent = ''; return; }
  if (!n) { info.textContent = ''; return; }
  const budget = chunkChars();
  const chunks = chunkText(text, budget);
  const tok = approxTokens(text);
  const ctx = Number(S.ctx) || 8192;
  let msg = chunks.length > 1 ? chunks.length + ' passages' : 'one passage';
  msg += ' \u00b7 ~' + fmt(tok) + ' tokens';
  info.textContent = msg;
  if (tok > ctx * 0.92) { info.className = 'meta warn'; info.textContent = msg + ' \u00b7 over num_ctx, run it in document mode'; }
  updateSheetMeta();
}
function chunkChars() {
  const ctx = Number(S.ctx) || 8192;
  return Math.max(900, Math.min(3600, Math.floor(ctx * 0.42 * CHARS_PER_TOKEN / 100) * 100));
}
function updateSheetMeta() {
  const n = RAW.length;
  const bits = [];
  if (n) bits.push(fmt(n) + ' chars');
  if (LAST && LAST.passages > 1) bits.push(LAST.passages + ' passages');
  if (LAST && LAST.speed) bits.push(LAST.speed.toFixed(1) + ' tok/s');
  if (LAST && LAST.ms) bits.push((LAST.ms / 1000).toFixed(1) + 's');
  if (LAST && LAST.sense && LAST.sense.pos) bits.push('sense · ' + LAST.sense.pos.toLowerCase());
  $('sheetMeta').textContent = bits.join(' · ');
}

/* ---------------------------------------------------------------- history/log */
function remember(srcText, out, meta) {
  if (!out) return;
  HIST.unshift({
    f: S.from, t: S.to, fs: ($('srcInput').value || ''), ts: ($('tgtInput').value || ''),
    mode: bodyMode(), src: srcText.slice(0, 600), out: out, ts_ms: Date.now(),
    model: meta && meta.model, ms: meta && meta.ms, toks: meta && meta.toks, tone: S.tone || ''
  });
  HIST = HIST.slice(0, 80);
  saveHistory();
  drawHistory();
}
function bodyMode() { return document.body.dataset.mode || 'tr'; }
function logRun(entry) {
  LOG.unshift(entry);
  LOG = LOG.slice(0, 60);
  saveLog();
  drawLog();
}

/* ---------------------------------------------------------------- engine */
function numPredict(srcTokens, mode) {
  if (S.maxtok) return clamp(parseInt(S.maxtok, 10) || 0, 32, 32000);
  if (mode === 'de') return clamp(Math.ceil(srcTokens * 3) + 512, 1536, 3072);
  return clamp(Math.ceil(srcTokens * 2.3) + 96, 256, 8192);
}
async function preflight(model) {
  if (!S.unload) return;
  try {
    const ps = await loadedModels();
    for (const m of ps) {
      if (m.name !== model) await unloadModel(m.name);
    }
  } catch (e) { /* server may not expose /api/ps */ }
}
function startBusy(label) {
  ttsStop();
  busy = true; userStop = false; AC = new AbortController();
  $('run').hidden = true; $('stop').hidden = false;
  setState(label, 'run');
  sheetState('run');
  $('verifyBox').hidden = true;
}
function endBusy() {
  busy = false; AC = null;
  $('stop').hidden = true; $('run').hidden = false;
}
function fillTrace(meta, prompt) {
  const kv = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '') kv.push('<span><span class="k">' + k + '</span> <b>' + esc(v) + '</b></span>'); };
  add('model', meta.model);
  add('passages', meta.passages);
  add('out tok', meta.toks);
  add('speed', meta.speed ? meta.speed.toFixed(1) + ' tok/s' : '');
  add('prompt tok', meta.ptoks);
  add('total', meta.ms ? (meta.ms / 1000).toFixed(1) + 's' : '');
  add('loaded in', meta.load ? secs(meta.load) : '');
  add('finish', meta.reason);
  $('traceKv').innerHTML = kv.join('');
  $('promptBox').textContent = prompt || '';
}

async function runTranslate(force) {
  if (busy) { toast('a run is still going - stop it first'); return; }
  hideMeanings();
  const mode = bodyMode();
  if (mode === 'doc') { runDoc(); return; }
  const text = $('src').value.trim();
  if (!text) { $('src').focus(); toast('nothing on the bench yet'); return; }
  let f, t;
  try { f = resolveLang($('srcInput').value); t = resolveLang($('tgtInput').value); }
  catch (e) { toast(e.message); return; }
  S.from = f.c; S.to = t.c; saveSettings(); syncDir();
  const def = mode === 'de';
  const model = (def && S.dmodel) ? S.dmodel : (S.model || '');
  if (!model) { toast('choose a model in settings'); openPanel('settings'); return; }

  const key = tmKey(def ? 'de' : 'tr', f.c, t.c, text);
  if (!force) {
    const m = memGet(key);
    if (m) {
      OUT = m.o; RAW = m.o;
      sheetState('done');
      $('sheet').lang = t.c;
      setResult(OUT, { rtl: langFont(t.c) === 'rtl' });
      setState('from memory', 'ok');
      LAST = { model: 'memory', kind: def ? 'de' : 'tr', passages: 1, toks: 0, ms: 0, srcFull: text, at: Date.now() };
      updateSheetMeta();
      $('sheetMeta').textContent += ' \u00b7 from memory ' + ago(m.ts);
      fillTrace(LAST, systemPrompt(f, t) + '\n\n' + text);
      toast('reused from memory - press Again to redo it');
      if (!def) startMeanings();
      return;
    }
  }

  const sp = def ? defPrompt(t) : systemPrompt(f, t);
  const chunks = def ? [text] : chunkText(text, chunkChars());
  const lets = { model: model, toks: 0, ptoks: 0, evalMs: 0, promptMs: 0, load: 0, reason: '' };
  const t0 = performance.now();
  startBusy(def ? 'looking it up' : 'translating');
  OUT = ''; curText = '';
  $('sheet').lang = t.c;
  setResult('', { rtl: langFont(t.c) === 'rtl' });
  paint('<span class="ph">' + (def ? 'reading the dictionary' : 'setting type') + '</span>');
  $('trace').open = false;

  let failed = null;
  const glossUsed = [];
  try {
    await preflight(model);
    for (let i = 0; i < chunks.length; i++) {
      if (userStop) break;
      const chunk = chunks[i];
      const prev = (i > 0 && OUT) ? tail(OUT, 600) : '';
      const note = prev
        ? 'The passage before this one was translated as \u00ab' + prev + '\u00bb; keep terminology consistent with it.'
        : '';
      const guide = def ? sp : systemPrompt(f, t, note);
      const guard = def ? { text: chunk, done: [] } : glossProtect(chunk);
      glossUsed.push.apply(glossUsed, guard.done);
      const payload = guard.text;
      const tok = approxTokens(payload);
      const msgs = [{ role: 'user', content: guide + '\n\n' + payload }];
      if (IMGS.length && /gemma|llava|vision|minicpm|vl/i.test(model)) {
        msgs[msgs.length - 1].images = IMGS.map((im) => im.b64);
      }
      const res = await chat({
        model: model,
        messages: msgs,
        options: {
          temperature: Number(S.temp) || 0,
          num_ctx: Number(S.ctx) || 8192,
          num_predict: numPredict(tok, def ? 'de' : 'tr'),
          top_p: 0.8, top_k: 20, repeat_penalty: 1.05
        },
        signal: AC.signal,
        onToken: (full) => { paintStream(OUT ? OUT + '\n\n' + full : full); }
      });
      const st = res.stats || {};
      lets.toks += st.eval_count || 0;
      lets.ptoks += st.prompt_eval_count || 0;
      lets.evalMs += (st.eval_duration || 0) / 1e6;
      lets.promptMs += (st.prompt_eval_duration || 0) / 1e6;
      lets.load += (st.load_duration || 0) / 1e6;
      lets.reason = st.done_reason || '';
      const piece = glossRestore(String(res.text || '').trim(), guard.done);
      OUT = OUT ? OUT.replace(/\s+$/, '') + '\n\n' + piece : piece;
      setResult(OUT, { rtl: langFont(t.c) === 'rtl' });
      setState(chunks.length > 1 ? 'passage ' + (i + 1) + ' of ' + chunks.length : (def ? 'defining' : 'translating'), 'run');
    }
  } catch (e) {
    if (e && e.name === 'AbortError') {
      if (STALLED) failed = new Error('no tokens for 45 s - the model or the server stalled');
    }
    else failed = e;
  }
  const ms = performance.now() - t0;
  endBusy();
  sheetState(failed ? 'err' : 'done');

  if (failed) {
    setState('error', 'err');
    if (!OUT) {
      setResult('', {});
      paint('<span class="ph">The server refused the run: ' + esc(failed.message) +
        '<br><br>Is Ollama answering on ' + esc(apiBase()) + '? Settings \u2192 Test connection.</span>');
    }
    toast('error: ' + failed.message);
    return;
  }
  if (!OUT) {
    setState(userStop ? 'stopped' : 'empty', userStop ? 'err' : 'ok');
    return;
  }
  const speed = lets.evalMs > 0 ? (lets.toks / (lets.evalMs / 1000)) : 0;
  const meta = {
    model: model, kind: def ? 'de' : 'tr', passages: chunks.length, toks: lets.toks, ptoks: lets.ptoks,
    ms: ms, speed: speed, load: lets.load, reason: lets.reason,
    srcFull: text, at: Date.now()
  };
  LAST = meta;
  $('speed').textContent = speed ? speed.toFixed(1) + ' tok/s' : '-';
  $('tokens').textContent = lets.toks ? fmt(lets.toks) : '-';
  $('promptSpeed').textContent = lets.promptMs > 0 ? (lets.ptoks / (lets.promptMs / 1000)).toFixed(0) + ' tok/s' : '-';
  $('load').textContent = lets.load ? secs(lets.load) : '-';
  $('modelChip').textContent = model;
  $('railMeta').textContent = (ms / 1000).toFixed(1) + 's \u00b7 ' + chunks.length + (chunks.length > 1 ? ' passages' : ' passage');
  fillTrace(meta, sp + '\n\n' + text);
  if (def) meta.note = 'definition';
  memPut(key, OUT, model);
  remember(text, OUT, meta);
  logRun({
    ts: Date.now(), mode: def ? 'define' : 'translate', f: f.c, t: t.c, model: model,
    chars: text.length, toks: lets.toks, ms: Math.round(ms), speed: Math.round(speed * 10) / 10,
    passages: chunks.length, reason: lets.reason, tone: S.tone || ''
  });
  updateSheetMeta();
  const missed = glossCheck(OUT, glossUsed);
  if (missed.length) {
    $('traceKv').innerHTML = ($('traceKv').innerHTML || '') +
      '<span><span class="k">glossary missed</span> <b>' + esc(missed.join(', ')) + '</b></span>';
    toast('the glossary term ' + missed.join(', ') + ' did not survive translation - check the answer');
  }
  if (lets.reason === 'length') {
    setState('cut at the token limit', 'err');
    toast('output hit num_predict - raise max output tokens in settings');
  } else {
    setState(userStop ? 'stopped' : 'done', userStop ? 'err' : 'ok');
  }
  if (!def && !userStop && chunks.length === 1) startMeanings();
}

/* ---------------------------------------------------------------- senses */
function meaningShort(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 60 || s.indexOf('\n') >= 0) return false;
  if (/[.!?؟。！]/.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 4;
}
function meaningEligible(src) {
  return bodyMode() === 'tr' && !busy && !!RAW && !!LAST &&
    LAST.kind === 'tr' && LAST.passages === 1 && LAST.srcFull === src && meaningShort(src);
}
function meaningPrompt(src, sf, tf) {
  const sl = sf.n + ' (' + sf.c + ')';
  const tl = tf.n + ' (' + tf.c + ')';
  return 'Bilingual dictionary task. Source: ' + JSON.stringify(src) + ' in ' + sl + '. Target: ' + tl + '.\n' +
    'List up to 6 distinct common meanings, grouped by part of speech. For each meaning write one short gloss in ' +
    sf.n + ', the ' + tf.n + ' translation, and 2-4 ' + sf.n + ' synonyms that show how this sense differs from ' +
    'the others. The part of speech, the gloss and the synonyms must stay in ' + sf.n + '; only the TERM is in ' +
    tf.n + '. Use the exact target variety. Do not invent rare senses.\n' +
    'Output exactly:\n' +
    'POS: <part of speech in ' + sf.n + '>\n' +
    'SENSE: <short gloss in ' + sf.n + '>\n' +
    'TERM: <term in ' + tf.n + '>\n' +
    'SYN: <' + sf.n + ' synonym>, <' + sf.n + ' synonym>\n' +
    'POS: ...\n' +
    '...\n\n' +
    'No other text.';
}
function cleanTerm(t) {
  let s = String(t || '').replace(/[*_\x60]/g, ' ').trim();
  s = s.replace(/^\s*(?:-|\d+[.)])\s+/, '');
  s = s.replace(/\s*\([A-Za-z][^)]*\)\s*$/, '');
  s = s.replace(/^[\s"'“”‘’]+|[\s"'“”‘’.,;:]+$/g, '');
  return s.replace(/\s+/g, ' ').trim();
}
function splitSyns(s) {
  return String(s || '').replace(/[*_\x60]/g, '')
    .split(/[,;،]/)
    .map((x) => x.replace(/^\s*-\s*/, '').trim())
    .filter((x) => x && !/^(none|n\/a|no synonyms?)$/i.test(x))
    .slice(0, 6);
}
function foldTerm(s) {
  return String(s || '').normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
function sameTerm(a, b) {
  const x = foldTerm(a);
  return !!x && x === foldTerm(b);
}
function parseMeanings(text) {
  const groups = [];
  const seenPos = new Map();
  let group = null;
  let row = null;
  const groupFor = (pos) => {
    const p = String(pos || '').replace(/[*_\x60]/g, '').replace(/\([^)]*\)/g, '').trim().toUpperCase() || 'MEANINGS';
    const key = foldTerm(p) || 'meanings';
    if (seenPos.has(key)) return seenPos.get(key);
    const g = { pos: p, rows: [] };
    seenPos.set(key, g);
    groups.push(g);
    return g;
  };
  const nextRow = () => {
    if (!group) group = groupFor('');
    row = { term: '', sense: '', syns: [] };
    group.rows.push(row);
    return row;
  };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^[*_\x60#\s]+/, '').replace(/[*_\x60\s]+$/, '');
    if (!line) continue;
    let m;
    if ((m = line.match(/^POS\s*[:：]\s*(.*)$/i))) {
      group = groupFor(m[1]);
      row = null;
      continue;
    }
    if ((m = line.match(/^SENSE\s*[:：]\s*(.*)$/i))) {
      row = nextRow();
      row.sense = m[1].replace(/[*_\x60]/g, '').trim();
      continue;
    }
    if ((m = line.match(/^(?:TERM|TRANSLATION)\s*[:：]\s*(.*)$/i))) {
      if (!row || row.term) row = nextRow();
      let t = m[1];
      const bar = t.indexOf('|');
      if (bar >= 0) {
        row.syns = splitSyns(t.slice(bar + 1));
        t = t.slice(0, bar);
      }
      row.term = cleanTerm(t);
      continue;
    }
    if ((m = line.match(/^(?:SYN|SYNONYMS?)\s*[:：]\s*(.*)$/i))) {
      if (!row) row = nextRow();
      row.syns = splitSyns(m[1]);
      continue;
    }
    if ((m = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/))) {
      const body = m[1];
      const bar = body.indexOf('|');
      const term = cleanTerm(bar >= 0 ? body.slice(0, bar) : body);
      if (!term) continue;
      if (!group) group = groupFor('');
      row = { term: term, sense: '', syns: bar >= 0 ? splitSyns(body.slice(bar + 1)) : [] };
      group.rows.push(row);
      continue;
    }
  }
  const out = [];
  for (const g of groups) {
    const seen = new Set();
    g.rows = g.rows.filter((r) => {
      r.term = cleanTerm(r.term);
      if (!r.term) return false;
      const k = foldTerm(r.term) + '|' + foldTerm(r.sense);
      if (seen.has(k)) return false;
      seen.add(k);
      r.syns = r.syns.filter((x, i) => r.syns.indexOf(x) === i);
      return true;
    });
    if (g.rows.length) out.push(g);
  }
  const capped = [];
  let left = 10;
  for (const g of out) {
    const rows = g.rows.slice(0, left);
    if (rows.length) capped.push({ pos: g.pos, rows: rows });
    left -= rows.length;
    if (left <= 0) break;
  }
  return capped;
}
function meaningOpen(on) {
  MEAN.open = !!on;
  $('meanBody').hidden = !MEAN.open;
  $('meanings').classList.toggle('closed', !MEAN.open);
  $('meanToggle').setAttribute('aria-expanded', String(MEAN.open));
}
function abortMeanings() {
  MEAN.token++;
  if (MEAN.ctrl) {
    try { MEAN.ctrl.abort(); } catch (e) { /* already gone */ }
    MEAN.ctrl = null;
  }
  MEAN.busy = false;
}
function hideMeanings() {
  abortMeanings();
  MEAN.groups = [];
  MEAN.source = '';
  $('meanings').hidden = true;
  $('meanGroups').innerHTML = '';
  $('meanSrc').textContent = '';
  $('meanCount').textContent = '';
  $('meanRefresh').disabled = true;
  $('meanRefresh').classList.remove('busy');
  $('proofwrap').classList.remove('hasmeanings');
}
function renderMeanings() {
  const groups = MEAN.groups || [];
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const pos = groups.length;
  $('meanCount').textContent = total
    ? total + (total === 1 ? ' meaning' : ' meanings') + (pos > 1 ? ' \u00b7 ' + pos + ' parts of speech' : '')
    : '';
  const termRtl = langFont(S.to) === 'rtl';
  const synRtl = langFont(S.from) === 'rtl';
  $('meanGroups').innerHTML = groups.map((g, gi) =>
    '<div class="mgroup"><div class="mpos">' + esc(g.pos) + '</div>' +
    g.rows.map((r, ri) => {
      const on = sameTerm(r.term, RAW);
      const sub = r.syns.length ? r.syns.join(', ') : r.sense;
      const label = r.term + (r.sense ? ' \u2014 ' + r.sense : '') +
        (r.syns.length ? ' (' + r.syns.join(', ') + ')' : '');
      return '<button type="button" class="mrow' + (on ? ' on' : '') + '" data-g="' + gi +
        '" data-r="' + ri + '" aria-pressed="' + on + '" title="' + esc(label) +
        '" aria-label="' + esc(label) + '">' +
        '<span class="mline"><span class="mterm' + (termRtl ? ' rtl' : '') +
        '" dir="auto">' + esc(r.term) + '</span>' +
        (on ? '<span class="muse">in use</span>' : '') + '</span>' +
        (sub ? '<span class="msyn' + (synRtl ? ' rtl' : '') + '" dir="auto">' + esc(sub) + '</span>' : '') +
        '</button>';
    }).join('') + '</div>'
  ).join('');
  $('meanRefresh').disabled = MEAN.busy;
}
function startMeanings() {
  const src = $('src').value.trim();
  if (!meaningEligible(src)) { hideMeanings(); return; }
  abortMeanings();
  const token = ++MEAN.token;
  const sf = byCode(S.from) || { n: S.from, c: S.from };
  const tf = byCode(S.to) || { n: S.to, c: S.to };
  const model = S.model || '';
  if (!model) { hideMeanings(); return; }
  MEAN.busy = true;
  MEAN.source = src;
  MEAN.groups = [];
  MEAN.ctrl = new AbortController();
  const ctrl = MEAN.ctrl;
  $('meanings').hidden = false;
  $('proofwrap').classList.add('hasmeanings');
  $('meanSrc').textContent = '\u201c' + (src.length > 34 ? src.slice(0, 33) + '\u2026' : src) + '\u201d';
  $('meanCount').textContent = 'finding senses\u2026';
  $('meanRefresh').disabled = true;
  $('meanRefresh').classList.add('busy');
  $('meanGroups').innerHTML = '<div class="mload" aria-label="Finding meanings"><i></i><i></i><i></i></div>';
  meaningOpen(true);
  let lastPaint = 0;
  chat({
    model: model,
    messages: [{ role: 'user', content: meaningPrompt(src, sf, tf) }],
    options: {
      temperature: 0.3, num_ctx: Number(S.ctx) || 8192, num_predict: 620,
      top_p: 0.9, top_k: 20, repeat_penalty: 1.05
    },
    signal: ctrl.signal,
    onToken: (full) => {
      if (token !== MEAN.token) return;
      const now = performance.now();
      if (now - lastPaint < 140) return;
      lastPaint = now;
      const groups = parseMeanings(full);
      if (groups.length) { MEAN.groups = groups; renderMeanings(); }
    }
  }).then((res) => {
    if (token !== MEAN.token) return;
    MEAN.busy = false;
    MEAN.ctrl = null;
    $('meanRefresh').disabled = false;
    $('meanRefresh').classList.remove('busy');
    const groups = parseMeanings(res.text);
    if (!groups.length) {
      MEAN.groups = [];
      $('meanCount').textContent = '';
      $('meanGroups').innerHTML = '<div class="merr"><span>No meanings came back.</span>' +
        '<button type="button" data-act="retry">Retry</button></div>';
      return;
    }
    MEAN.groups = groups;
    renderMeanings();
  }).catch((err) => {
    if (token !== MEAN.token) return;
    MEAN.busy = false;
    MEAN.ctrl = null;
    $('meanRefresh').disabled = false;
    $('meanRefresh').classList.remove('busy');
    MEAN.groups = [];
    $('meanCount').textContent = '';
    $('meanGroups').innerHTML = '<div class="merr"><span>' +
      esc(err && err.name === 'AbortError' ? 'The lookup stalled.' : 'The lookup failed.') +
      '</span><button type="button" data-act="retry">Retry</button></div>';
  });
}
function adoptSense(gi, ri, keepFocus) {
  const g = MEAN.groups[gi];
  const r = g && g.rows[ri];
  if (!r || !r.term || sameTerm(r.term, RAW)) return;
  ttsStop();
  RAW = r.term;
  if (LAST) {
    LAST.sense = { term: r.term, pos: g.pos, gloss: r.sense || '' };
    LAST.back = null;
  }
  $('verifyBox').hidden = true;
  $('raw').classList.remove('on');
  $('raw').textContent = 'Source';
  $('sheet').lang = S.to;
  setResult(r.term, { rtl: langFont(S.to) === 'rtl', keepScroll: true });
  sheetState('done');
  setActions(true);
  updateSheetMeta();
  if (HIST[0] && HIST[0].src === MEAN.source && HIST[0].f === S.from && HIST[0].t === S.to) {
    HIST[0].out = r.term;
    HIST[0].sense = { pos: g.pos, gloss: r.sense || '' };
    saveHistory();
    drawHistory();
  }
  const key = tmKey('tr', S.from, S.to, MEAN.source);
  if (TM[key]) { TM[key].o = r.term; TM[key].ts = Date.now(); saveMemory(); }
  renderMeanings();
  if (keepFocus) {
    const row = $('meanGroups').querySelector('.mrow.on');
    if (row) { try { row.focus({ preventScroll: true }); } catch (e) { row.focus(); } }
  }
  toast(g.pos === 'MEANINGS' ? 'using this sense' : 'using the ' + g.pos.toLowerCase() + ' sense');
}

/* ---------------------------------------------------------------- verify */
function words(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
}
function levRatio(a, b) {
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  let prev = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}
async function checkBack() {
  if (busy) { toast('wait for the current run'); return; }
  if (!RAW) return;
  const f = resolveLang($('srcInput').value), t = resolveLang($('tgtInput').value);
  const model = S.model || '';
  if (!model) { toast('no model selected'); return; }
  const btn = $('verifyBtn');
  btn.disabled = true; btn.classList.add('on');
  const box = $('verifyBox');
  box.hidden = false;
  $('vScore').textContent = '\u2026';
  $('vScore').className = 'score';
  $('vNote').textContent = 'translating the answer back to ' + f.n;
  try {
    await preflight(model);   /* one 4 GB card: do not leave the other model resident */
    const res = await chat({
      model: model,
      messages: [{ role: 'user', content: systemPrompt(t, f) + '\n\n' + RAW }],
      options: { temperature: 0, num_ctx: Number(S.ctx) || 8192, num_predict: numPredict(approxTokens(RAW), 'tr') }
    });
    const back = String(res.text || '').trim();
    const orig = (LAST && LAST.srcFull) || $('src').value;
    const score = Math.round(Math.max(0, levRatio(words(back), words(orig))) * 100);
    const a = new Set(words(orig)), b = words(back);
    const missing = Array.from(a).filter((w) => w.length > 3 && b.indexOf(w) < 0).slice(0, 6);
    $('vScore').textContent = score + '%';
    $('vScore').className = 'score ' + (score >= 78 ? 'good' : score >= 55 ? 'warn' : 'bad');
    $('vNote').innerHTML = 'of the wording survived the round trip' +
      (missing.length ? ' \u00b7 absent from the way back: <b>' + esc(missing.join(', ')) + '</b>' : '') +
      '<br><span style="color:var(--mute)">' + esc(back.slice(0, 320)) + (back.length > 320 ? '\u2026' : '') + '</span>';
    LAST.back = back;
    $('traceKv').innerHTML += '<span><span class="k">back-translation</span> <b>' + score + '%</b></span>';
  } catch (e) {
    $('vScore').textContent = '!';
    $('vScore').className = 'score bad';
    $('vNote').textContent = e.message;
  }
  btn.disabled = false; btn.classList.remove('on');
}

/* ---------------------------------------------------------------- read aloud */
const TTS = { info: null, audio: null, run: 0, on: false, fellBack: false, warned: '', btn: null };
window.__tts = TTS;  /* debug hook: inspect or stop read-aloud from the console */
window.__S = S;    /* debug hook: read or tweak settings from the console */

function ttsPlain(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function chunkText(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const parts = clean.match(/[^.!?\u2026]+[.!?\u2026]+["')\]]?|[^.!?\u2026]+$/g) || [clean];
  const out = [];
  let cur = '';
  parts.forEach((raw) => {
    const p = raw.trim();
    if (!p) return;
    if (cur && (cur.length + p.length + 1) > max) { out.push(cur); cur = p; }
    else cur = cur ? cur + ' ' + p : p;
  });
  if (cur) out.push(cur);
  const fin = [];
  out.forEach((c) => {
    if (c.length <= max * 1.4) { fin.push(c); return; }
    let rest = c;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(' ', max);
      if (cut < max * 0.4) cut = rest.indexOf(' ', max);
      if (cut < 0) break;
      fin.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) fin.push(rest);
  });
  return fin;
}

async function ttsInfo() {
  try {
    const res = await fetch('tts/info', { cache: 'no-store' });
    if (!res.ok) throw new Error('no tts');
    const data = await res.json();
    TTS.info = {
      ok: !!data.ok,
      engine: data.engine || '',
      voices: Array.isArray(data.voices) ? data.voices : []
    };
  } catch (e) {
    TTS.info = { ok: false, voices: [] };
  }
  ttsNote();
  return TTS.info;
}

function ttsNote() {
  const n = $('ttsNote');
  if (!n) return;
  const info = TTS.info;
  if (!info) { n.textContent = 'checking the local voice...'; return; }
  if (info.ok) {
    const names = (info.voices || []).map((v) => v.label).join(' / ');
    n.textContent = 'Installed: ' + names + '. The voice follows the language of the side you read; other languages use the browser voice.';
  } else {
    n.textContent = 'The tts folder was not found next to gui/. Read aloud falls back to the browser voice.';
  }
}

function voiceFor(lang, pref) {
  const fam = String(lang || '').toLowerCase().split('-')[0];
  const has = (id) => !!(TTS.info && TTS.info.ok && (TTS.info.voices || []).some((v) => v.id === id));
  if (pref === 'system') return null;
  if (fam === 'en') {
    if (pref === 'us' || pref === 'gb') return has(pref) ? pref : (has('us') ? 'us' : null);
    return has('us') ? 'us' : (has('gb') ? 'gb' : null);
  }
  return null;
}

function pickVoice(lang) {
  if (!('speechSynthesis' in window)) return null;
  const want = String(lang || 'en').toLowerCase();
  const base = want.split('-')[0];
  const pri = ['natural', 'google us english', 'google uk english', 'aria', 'guy', 'samantha', 'daniel', 'zira', 'david', 'google'];
  let best = null;
  let bestScore = -1;
  speechSynthesis.getVoices().forEach((v) => {
    const vl = String(v.lang || '').toLowerCase();
    if (!vl) return;
    let score = vl === want ? 100 : (vl.split('-')[0] === base ? 40 : -1);
    if (score < 0) return;
    const nm = String(v.name || '').toLowerCase();
    pri.forEach((k, i) => { if (nm.indexOf(k) >= 0) score += 30 - i; });
    if (!v.localService) score -= 4;
    if (score > bestScore) { bestScore = score; best = v; }
  });
  return best;
}

function playUrl(url, run) {
  return new Promise((resolve) => {
    if (run !== TTS.run) { resolve(); return; }
    const a = TTS.audio || (TTS.audio = new Audio());
    a.onended = null;
    a.onerror = null;
    a.src = url;
    a.onended = () => resolve();
    a.onerror = () => resolve();
    const p = a.play();
    if (p && p.catch) p.catch(() => resolve());
  });
}

async function speakNeural(chunks, lang, run, voice) {
  const rate = clamp(Number(S.rate) || 1, 0.6, 1.4);
  const urls = [];
  const make = (text) => fetch('tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text, voice: voice, rate: rate })
  }).then((r) => {
    if (!r.ok) throw new Error('tts ' + r.status);
    return r.blob();
  }).then((b) => {
    const u = URL.createObjectURL(b);
    urls.push(u);
    return u;
  });

  let pending = make(chunks[0]);
  let i = 0;
  while (i < chunks.length && run === TTS.run) {
    let url;
    try {
      url = await pending;
    } catch (e) {
      urls.forEach((u) => URL.revokeObjectURL(u));
      ttsSystem(chunks.slice(i), lang, run);
      return;
    }
    if (run !== TTS.run) break;
    pending = (i + 1 < chunks.length) ? make(chunks[i + 1]) : null;
    await playUrl(url, run);
    i++;
  }
  urls.forEach((u) => URL.revokeObjectURL(u));
  if (run === TTS.run) ttsEnd();
}

function ttsSystem(chunks, lang, run) {
  if (!('speechSynthesis' in window)) { ttsEnd(); toast('this browser has no speech engine'); return; }
  const fam = String(lang || 'en').toLowerCase().split('-')[0];
  if (TTS.info && TTS.info.ok && TTS.warned !== fam) {
    TTS.warned = fam;
    toast('no local voice for "' + fam + '" - using the browser voice');
  }
  const v = pickVoice(lang);
  const rate = clamp(Number(S.rate) || 1, 0.6, 1.4);
  let i = 0;
  const keep = setInterval(() => {
    if (run !== TTS.run) { clearInterval(keep); return; }
    if (speechSynthesis.speaking && !speechSynthesis.paused) {
      speechSynthesis.pause();
      speechSynthesis.resume();
    }
  }, 9000);
  const step = () => {
    if (run !== TTS.run) { clearInterval(keep); return; }
    if (i >= chunks.length) { clearInterval(keep); ttsEnd(); return; }
    const u = new SpeechSynthesisUtterance(chunks[i++]);
    if (v) u.voice = v;
    u.lang = String(lang || 'en');
    u.rate = rate;
    u.onend = step;
    u.onerror = step;
    speechSynthesis.speak(u);
  };
  step();
  if (!v) toast('no ' + String(lang || 'en').split('-')[0] + ' voice in this browser - using the default');
}

function ttsResetBtn(btn) {
  if (!btn) return;
  btn.classList.remove('on');
  btn.textContent = 'Read';
}

function ttsEnd() {
  TTS.on = false;
  if (TTS.audio) { TTS.audio.onended = null; TTS.audio.onerror = null; }
  ttsResetBtn(TTS.btn || $('speak'));
  TTS.btn = null;
}

function ttsStop() {
  TTS.run++;
  if (TTS.audio) {
    TTS.audio.pause();
    TTS.audio.onended = null;
    TTS.audio.onerror = null;
    TTS.audio.removeAttribute('src');
    try { TTS.audio.load(); } catch (e) { /* ignore */ }
  }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  ttsEnd();
}

function ttsStart(text, lang, btn, forceVoice) {
  const chunks = chunkText(ttsPlain(text), 220);
  if (!chunks.length) return;
  if (TTS.on) ttsStop();
  const voice = forceVoice
    ? ((TTS.info && TTS.info.ok && (TTS.info.voices || []).some((v) => v.id === forceVoice)) ? forceVoice : null)
    : voiceFor(lang, S.voice);
  const run = ++TTS.run;
  TTS.on = true;
  TTS.btn = btn || $('speak');
  TTS.btn.classList.add('on');
  TTS.btn.textContent = 'Stop';
  if (voice) speakNeural(chunks, lang, run, voice);
  else ttsSystem(chunks, lang, run);
}

function speak() {
  const btn = $('speak');
  if (TTS.on && TTS.btn === btn) { ttsStop(); return; }
  if (!RAW) return;
  ttsStart(RAW, String(S.to || 'en'), btn);
}

function readSource() {
  const btn = $('readSrc');
  if (!btn) return;
  if (TTS.on && TTS.btn === btn) { ttsStop(); return; }
  const text = $('src').value.trim();
  if (!text) { toast('nothing to read yet'); return; }
  ttsStart(text, String(S.from || 'en'), btn);
}

function drawVox() {
  const want = S.voice === 'gb' ? 'gb' : (S.voice === 'system' ? '' : 'us');
  document.querySelectorAll('.voxb').forEach((b) => b.classList.toggle('on', b.dataset.v === want));
}

function ttsTest() {
  ttsStop();
  const text = 'The lighthouse keeper noted every ship that passed the reef, and the fishermen trusted his notes more than the charts.';
  ttsStart(text, 'en', $('speak'), S.voice === 'gb' ? 'gb' : 'us');
}
/* ---------------------------------------------------------------- document */
let DOC = null;
async function loadDocFile(file) {
  if (!file) return;
  const name = file.name || 'pasted.txt';
  if (DOC && DOC.segs && DOC.segs.some((s) => s.out)) {
    if (!confirm('Replace the document on the bench?')) return;
  }
  const text = await file.text();
  const parsed = parseDoc(name, text);
  if (!parsed.segs.length) { toast('no text found in ' + name); return; }
  DOC = { name: name, kind: parsed.kind, segs: parsed.segs, done: 0, status: 'idle', raw: text, output: '' };
  DOC.segs.forEach((s, i) => { s.i = i; s.out = ''; });
  applyMode('doc');
  drawDoc();
  setResult('', {});
  setState('document loaded', 'ok');
  $('srcEyebrow').textContent = 'document';
  updateSheetMeta();
}
function drawDoc() {
  const list = $('docList');
  if (!DOC) {
    list.innerHTML = '<div class="empty">no document on the bench</div>';
    $('docDrop').hidden = false;
    return;
  }
  const total = DOC.segs.length;
  const done = DOC.segs.filter((s) => s.out).length;
  const rows = DOC.segs.slice(0, 400).map((s, i) => {
    const cls = s.out ? 'done' : (DOC.status === 'run' && i === DOC.cursor ? 'run' : '');
    return '<div class="docrow ' + cls + '"><span class="n">' + pad(i + 1) + '</span>' +
      '<span class="nm">' + esc(s.text.replace(/\s+/g, ' ').slice(0, 90)) + '</span>' +
      '<span class="sz">' + (s.t0 ? esc(s.t0.slice(0, 8)) : (s.text.length + 'ch')) + '</span>' +
      '<span class="st"></span></div>';
  }).join('');
  list.innerHTML =
    '<div class="docrow" style="grid-template-columns:minmax(0,1fr) auto;border-bottom:1px solid var(--rule-strong)">' +
      '<span class="nm"><b>' + esc(DOC.name) + '</b><br><span class="tag-dim">' + DOC.kind.toUpperCase() + ' \u00b7 ' +
      done + '/' + total + ' segments</span></span>' +
      '<button class="btn quiet tiny" id="docDrop2">Replace</button>' +
    '</div>' +
    (total > 400 ? '<div class="empty">showing the first 400 segments</div>' : '') +
    rows;
  const rep = $('docDrop2');
  if (rep) rep.onclick = () => $('fileDoc').click();
  $('docDrop').hidden = true;
  $('docList').hidden = false;
  updateSheetMeta();
}
function parseNumbered(txt, n) {
  const rows = [];
  const re = /^\s*(\d{1,3})\s*[.)\-:]\s*(.*)$/;
  for (const line of String(txt).split(/\r?\n/)) {
    const m = line.match(re);
    if (m) rows.push({ n: Number(m[1]), t: m[2] });
    else if (rows.length && line.trim()) rows[rows.length - 1].t += ' ' + line.trim();
  }
  const map = new Map(rows.map((r) => [r.n, r.t.trim()]));
  const out = [];
  for (let i = 1; i <= n; i++) {
    if (!map.has(i) || !map.get(i)) return null;
    out.push(map.get(i));
  }
  return out;
}
async function runDoc() {
  if (busy) { toast('a run is still going'); return; }
  if (!DOC) { $('fileDoc').click(); return; }
  let f, t;
  try { f = resolveLang($('srcInput').value); t = resolveLang($('tgtInput').value); }
  catch (e) { toast(e.message); return; }
  const model = S.model || '';
  if (!model) { toast('choose a model in settings'); return; }
  S.from = f.c; S.to = t.c; saveSettings(); syncDir();

  const pending = DOC.segs.filter((s) => !s.out && s.text.trim());
  if (!pending.length) { toast('this document is already translated'); return; }
  const budget = Math.min(1500, chunkChars());
  const batches = [];
  let cur = [], size = 0;
  for (const s of pending) {
    const add = s.text.length + 8;
    if (cur.length && size + add > budget) { batches.push(cur); cur = []; size = 0; }
    cur.push(s); size += add;
  }
  if (cur.length) batches.push(cur);

  startBusy('document 0/' + DOC.segs.length);
  DOC.status = 'run';
  let toks = 0, evalMs = 0, promptMs = 0, ptoks = 0;
  const t0 = performance.now();
  let failed = null;
  const basePrompt = 'You are a professional ' + f.n + ' to ' + t.n + ' translator. You receive numbered lines. ' +
    'Translate every line into ' + t.n + ' and reply with the same numbering, one line per item, nothing else. ' +
    'Never merge or split an item. Preserve names, numbers and formatting.';
  try {
    await preflight(model);
    for (let b = 0; b < batches.length; b++) {
      if (userStop) break;
      const batch = batches[b];
      DOC.cursor = batch[0].i;
      drawDoc();
      const user = batch.map((s, k) => (k + 1) + '. ' + s.text.replace(/\s+/g, ' ')).join('\n');
      const guard = glossProtect(user);
      const res = await chat({
        model: model,
        messages: [
          { role: 'user', content: basePrompt + '\n\n' + guard.text }
        ],
        options: {
          temperature: Number(S.temp) || 0, num_ctx: Number(S.ctx) || 8192,
          num_predict: clamp(Math.ceil(approxTokens(user) * 2.5) + 80, 256, 8192),
          top_p: 0.8, top_k: 20
        },
        signal: AC.signal,
        onToken: (full) => {
          const partial = parseNumbered(full, batch.length);
          if (partial) {
            const live = DOC.segs.map((s) => s.out || s.text).join('\n');
            setResult(live, { keepScroll: true });
          }
        }
      });
      const st = res.stats || {};
      toks += st.eval_count || 0;
      ptoks += st.prompt_eval_count || 0;
      evalMs += (st.eval_duration || 0) / 1e6;
      promptMs += (st.prompt_eval_duration || 0) / 1e6;
      let lines = parseNumbered(res.text, batch.length);
      if (!lines) {
        const rawLines = String(res.text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (rawLines.length === batch.length) lines = rawLines;
      }
      if (!lines) {
        for (const s of batch) {
          const g1 = glossProtect(s.text);
          const one = await chat({
            model: model,
            messages: [{ role: 'user', content: systemPrompt(f, t) + '\n\n' + g1.text }],
            options: { temperature: Number(S.temp) || 0, num_ctx: Number(S.ctx) || 8192, num_predict: numPredict(approxTokens(s.text), 'tr') },
            signal: AC.signal
          });
          s.out = glossRestore(String(one.text || '').trim(), g1.done);
          const st1 = one.stats || {};
          toks += st1.eval_count || 0;
        }
      } else {
        batch.forEach((s, k) => { s.out = glossRestore(lines[k], guard.done); });
      }
      DOC.done = DOC.segs.filter((s) => s.out).length;
      setState('document ' + DOC.done + '/' + DOC.segs.length, 'run');
      drawDoc();
    }
  } catch (e) {
    if (!e || e.name !== 'AbortError') failed = e;
    else if (STALLED) failed = new Error('no tokens for 45 s - the model or the server stalled');
  }
  const ms = performance.now() - t0;
  endBusy();
  DOC.status = failed ? 'err' : 'done';
  DOC.output = DOC.segs.map((s) => s.out || s.text).join('\n\n');
  const rtl = langFont(t.c) === 'rtl';
  $('sheet').lang = t.c;
  setResult(DOC.output, { rtl: rtl });
  drawDoc();
  if (failed) { setState('error', 'err'); toast(failed.message); return; }
  const speed = evalMs > 0 ? toks / (evalMs / 1000) : 0;
  LAST = {
    model: model, passages: batches.length, toks: toks, ptoks: ptoks, ms: ms,
    speed: speed, srcFull: DOC.raw, doc: DOC.name, at: Date.now()
  };
  $('speed').textContent = speed ? speed.toFixed(1) + ' tok/s' : '-';
  $('tokens').textContent = toks ? fmt(toks) : '-';
  $('load').textContent = '-';
  $('modelChip').textContent = model;
  $('railMeta').textContent = DOC.name + ' \u00b7 ' + (ms / 1000).toFixed(1) + 's';
  fillTrace(LAST, basePrompt);
  memPut(tmKey('doc', f.c, t.c, DOC.raw), DOC.output, model);
  logRun({
    ts: Date.now(), mode: 'document', f: f.c, t: t.c, model: model, chars: DOC.raw.length,
    toks: toks, ms: Math.round(ms), speed: Math.round(speed * 10) / 10,
    passages: batches.length, name: DOC.name, tone: S.tone || ''
  });
  updateSheetMeta();
  setState(userStop ? 'stopped' : 'document done', userStop ? 'err' : 'ok');
}

/* ---------------------------------------------------------------- exports */
function buildExport(fmt) {
  const f = S.from, t = S.to;
  const base = 'verso-' + f + '-' + t + '-' + stamp();
  if (fmt === 'json') {
    return {
      name: base + '.json',
      mime: 'application/json',
      text: JSON.stringify({
        app: 'verso', at: new Date().toISOString(), from: f, to: t, tone: S.tone || '',
        model: LAST && LAST.model, ms: LAST && LAST.ms, tokens: LAST && LAST.toks,
        document: DOC ? DOC.name : null,
        segments: DOC ? DOC.segs.map((s) => ({ t0: s.t0, t1: s.t1, text: s.text, out: s.out })) : null,
        text: RAW
      }, null, 2)
    };
  }
  if (fmt === 'srt') {
    const segs = DOC ? DOC.segs : splitSentences(RAW).filter((s) => s.trim()).map((s, i) => {
      const to = (n) => '00:00:' + pad(Math.floor(n / 1000)) + ',' + String(n % 1000).padStart(3, '0');
      return { t0: to(i * 3500), t1: to(i * 3500 + 3200), text: s, out: s };
    });
    const isVtt = DOC && DOC.kind === 'vtt';
    return { name: base + (isVtt ? '.vtt' : '.srt'), mime: 'text/plain', text: buildSrt(segs, isVtt) };
  }
  return { name: base + '.' + (fmt === 'md' ? 'md' : 'txt'), mime: 'text/plain', text: RAW };
}
async function exportAs(fmt) {
  if (!RAW && !DOC) return;
  const e = buildExport(fmt);
  download(e.name, e.text, e.mime);
}

/* ---------------------------------------------------------------- panels */
const VIEWS = {
  glossary: { title: 'Glossary', tag: 'terms' },
  history: { title: 'History', tag: 'memory' },
  log: { title: 'Log', tag: 'requests' },
  settings: { title: 'Settings', tag: 'bench' }
};
let panelView = null;
function openPanel(view) {
  panelView = view;
  const meta = VIEWS[view];
  $('panelTitle').textContent = meta.title;
  $('panelTag').textContent = meta.tag;
  $$('.view').forEach((s) => { s.hidden = s.dataset.view !== view; });
  $('panel').classList.add('open');
  $('panel').setAttribute('aria-hidden', 'false');
  $('scrim').classList.add('open');
  if (view === 'glossary') drawGlossary();
  if (view === 'history') drawHistory();
  if (view === 'log') drawLog();
  if (view === 'settings') fillSettings();
  $('panelClose').focus({ preventScroll: true });
}
function closePanel() {
  $('panel').classList.remove('open');
  $('panel').setAttribute('aria-hidden', 'true');
  $('scrim').classList.remove('open');
  panelView = null;
}
function togglePanel(view) { (panelView === view) ? closePanel() : openPanel(view); }

function drawGlossary() {
  const rows = $('glossRows');
  if (!GLOSS.length) {
    rows.innerHTML = '<div class="empty">no terms yet - the model guesses, sometimes badly</div>';
  } else {
    rows.innerHTML = GLOSS.map((g, i) =>
      '<div class="grow" data-i="' + i + '">' +
        '<input class="a" value="' + esc(g.a) + '" placeholder="source term" aria-label="source term">' +
        '<span class="ar">\u2192</span>' +
        '<input class="b" value="' + esc(g.b) + '" placeholder="' + (g.pin ? 'left as is' : 'must become') + '" aria-label="target term"' + (g.pin ? ' disabled' : '') + '>' +
        '<button class="pin" data-act="pin" title="' + (g.pin ? 'kept as written - click to translate it' : 'keep untranslated') + '" aria-pressed="' + !!g.pin + '">' + (g.pin ? '\u25c6' : '\u25c7') + '</button>' +
        '<button class="del" data-act="del" title="remove">\u00d7</button>' +
      '</div>').join('');
  }
  $('panelTag').textContent = GLOSS.length + (GLOSS.length === 1 ? ' term' : ' terms');
  $('panelNote').textContent = 'written into every prompt';
}
let glossTimer = null;
function glossChanged() {
  clearTimeout(glossTimer);
  glossTimer = setTimeout(() => {
    saveGloss();
    $('panelTag').textContent = GLOSS.length + (GLOSS.length === 1 ? ' term' : ' terms');
  }, 350);
}

function drawHistory() {
  const list = $('histList');
  if (!HIST.length) { list.innerHTML = '<div class="empty">nothing yet</div>'; return; }
  list.innerHTML = HIST.map((h, i) =>
    '<div class="hrow" data-i="' + i + '" tabindex="0">' +
      '<div class="top"><span class="op">' + esc(h.mode === 'define' ? 'define' : h.mode === 'document' ? 'doc' : 'tr') + '</span>' +
        '<span>' + esc(h.f) + ' \u2192 ' + esc(h.t) + '</span>' +
        '<span class="tm">' + ago(h.ts_ms || h.ts) + '</span></div>' +
      '<div class="src" dir="auto">' + esc((h.src || '').slice(0, 220)) + '</div>' +
      '<div class="dst" dir="auto">' + esc((h.out || '').replace(/\s+/g, ' ').slice(0, 200)) + '</div>' +
    '</div>').join('');
  $('panelTag').textContent = HIST.length + (HIST.length === 1 ? ' entry' : ' entries');
  $('panelNote').textContent = 'click an entry to restore it';
}
function restoreHistory(i) {
  const h = HIST[i];
  if (!h) return;
  hideMeanings();
  S.from = h.f; S.to = h.t; saveSettings();
  srcCombo.sync(); tgtCombo.sync(); syncDir();
  applyMode(h.mode === 'document' ? 'doc' : (h.mode === 'define' ? 'de' : 'tr'));
  $('src').value = h.src || '';
  RAW = h.out || '';
  LAST = { model: h.model || 'restored', srcFull: h.src || '', ms: h.ms || 0, toks: h.toks || 0 };
  $('sheet').lang = S.to;
  setResult(RAW, { rtl: langFont(S.to) === 'rtl' });
  sheetState('done');
  setState('restored', 'ok');
  updateCounts(); updateSheetMeta();
  closePanel();
}
function exportLog() {
  if (!LOG.length) { toast('nothing in the log yet'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  const text = LOG.slice().reverse().map((l) => JSON.stringify(l)).join('\n') + '\n';
  download('verso-log-' + stamp + '.jsonl', text, 'application/x-ndjson');
}

function drawLog() {
  const list = $('logList');
  if (!LOG.length) { list.innerHTML = '<div class="empty">no runs recorded</div>'; return; }
  list.innerHTML = LOG.map((l) => {
    const d = new Date(l.ts);
    return '<div class="hrow" style="cursor:default">' +
      '<div class="top"><span class="op">' + esc(l.mode) + '</span>' +
        '<span>' + esc(l.f) + ' \u2192 ' + esc(l.t) + '</span>' +
        '<span class="tm">' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + '</span></div>' +
      '<div class="src">' + fmt(l.chars) + ' chars \u2192 ' + fmt(l.toks || 0) + ' tokens \u00b7 ' +
        (l.speed || 0) + ' tok/s \u00b7 ' + ((l.ms || 0) / 1000).toFixed(1) + 's' +
        (l.passages > 1 ? ' \u00b7 ' + l.passages + ' passages' : '') + '</div>' +
      '<div class="dst">' + esc((l.model || '') + (l.name ? ' \u00b7 ' + l.name : '')) + '</div></div>';
  }).join('');
  $('panelTag').textContent = LOG.length + ' runs';
  $('panelNote').textContent = 'timings only, kept locally';
}

/* ---------------------------------------------------------------- settings */
function fillSettings() {
  $('setHost').value = S.host;
  $('setTemp').value = S.temp;
  $('setCtx').value = S.ctx;
  $('setMax').value = S.maxtok;
  $('setKeep').value = S.keep;
  $('setTone').value = S.tone || '';
  $('setWarm').checked = !!S.warm;
  $('setUnload').checked = !!S.unload;
  $('setDetect').checked = !!S.autodetect;
  $('setVoice').value = S.voice || 'auto';
  drawVox();
  $('setRate').value = clamp(Number(S.rate) || 1, 0.6, 1.4);
  $('rateVal').textContent = (clamp(Number(S.rate) || 1, 0.6, 1.4)).toFixed(2) + '\u00d7';
  fillModelSelects();
}
let MODELS = [];
function fillModelSelects() {
  const list = MODELS.length ? MODELS : (S.model ? [S.model] : []);
  $('setModel').innerHTML = list.length
    ? list.map((m) => '<option value="' + esc(m) + '"' + (m === S.model ? ' selected' : '') + '>' + esc(m) + '</option>').join('')
    : '<option value="">no model installed</option>';
  $('setDModel').innerHTML = '<option value="">(same as the main model)</option>' +
    list.map((m) => '<option value="' + esc(m) + '"' + (m === S.dmodel ? ' selected' : '') + '>' + esc(m) + '</option>').join('');
}
async function pingServer() {
  const st = $('status');
  st.classList.remove('ok', 'err'); st.classList.add('busy');
  setState('connecting', 'run');
  try {
    MODELS = await listModels();
    const ps = await loadedModels().catch(() => []);
    if (!S.model || MODELS.indexOf(S.model) < 0) {
      S.model = MODELS.find((m) => /translategemma.*fast/i.test(m)) ||
                MODELS.find((m) => /translategemma/i.test(m)) ||
                MODELS[0] || '';
      saveSettings();
    }
    if (!S.dmodel || MODELS.indexOf(S.dmodel) < 0) {
      S.dmodel = MODELS.find((m) => /uncensored.*32k/i.test(m)) ||
                 MODELS.find((m) => /uncensored/i.test(m)) ||
                 MODELS.find((m) => /qwen/i.test(m)) || '';
      saveSettings();
    }
    fillModelSelects();   /* after the defaults above, so the two dropdowns agree */
    $('modelChip').textContent = (ps[0] && ps[0].name) || S.model || '-';
    setState(MODELS.length + ' models \u00b7 ready', 'ok');
    toast('connected to ' + apiBase() + ' (' + MODELS.length + ' models)');
    return true;
  } catch (e) {
    setState('server offline', 'err');
    toast('cannot reach ' + apiBase() + ' - is 6-gui.bat running?');
    return false;
  }
}

/* ---------------------------------------------------------------- modes */
function applyMode(m) {
  hideMeanings();
  if (m !== 'doc') m = (m === 'de' ? 'de' : 'tr');
  document.body.dataset.mode = m;
  $('bench').dataset.mode = m;
  $$('.tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
  const isDoc = m === 'doc';
  $('src').hidden = isDoc;
  $$('.srcarea').forEach((n) => { n.hidden = isDoc; });
  $('docDrop').hidden = !isDoc || !!DOC;
  $('docList').hidden = !isDoc || !DOC;
  $('srcEyebrow').textContent = isDoc ? 'document' : m === 'de' ? 'word or phrase' : 'source';
  $('tgtEyebrow').textContent = m === 'de' ? 'defined in' : 'target';
  $('runLabel').textContent = isDoc ? 'Translate document' : m === 'de' ? 'Define' : 'Translate';
  $('src').placeholder = m === 'de'
    ? 'A word, an idiom, a phrase. The answer comes back as a short dictionary entry.'
    : 'Type or paste a passage. Ctrl + Enter sends it to the press.';
  if (isDoc && DOC) drawDoc();
  updateCounts();
}
function syncDir() {
  $('dirLabel').textContent = S.from + ' \u2192 ' + S.to;
  $('sheet').lang = S.to;
}

/* ---------------------------------------------------------------- images */
const IMGS = [];
function addImage(file) {
  if (!/^image\//.test(file.type)) { toast('that is not an image'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const url = String(reader.result);
    IMGS.push({ url: url, b64: url.split(',')[1] || '', name: file.name });
    drawThumbs();
    toast('image attached - run it with a vision model');
  };
  reader.readAsDataURL(file);
}
function drawThumbs() {
  $('thumbs').innerHTML = IMGS.map((im, i) =>
    '<span class="thumb"><img src="' + im.url + '" alt=""><b data-i="' + i + '" title="remove">\u00d7</b></span>').join('');
}

/* ---------------------------------------------------------------- boot */
const srcCombo = makeCombo('src', () => S.from, (c) => { S.from = c; saveSettings(); syncDir(); hideMeanings(); });
const tgtCombo = makeCombo('tgt', () => S.to, (c) => { S.to = c; saveSettings(); syncDir(); hideMeanings(); });

function wire() {
  /* tabs + modes */
  $$('.tab').forEach((b) => b.addEventListener('click', () => { applyMode(b.dataset.mode); }));
  $('swap').addEventListener('click', () => {
    const a = S.from; S.from = S.to; S.to = a;
    saveSettings(); srcCombo.sync(); tgtCombo.sync(); syncDir(); hideMeanings();
    toast(S.from + ' \u2192 ' + S.to);
  });
  $('retry').addEventListener('click', () => runTranslate(true));
  $('run').addEventListener('click', () => runTranslate(false));
  $('stop').addEventListener('click', () => {
    userStop = true;
    setState('stopping', 'run');
    if (AC) AC.abort();
  });
  $('src').addEventListener('input', hideMeanings);
  $('src').addEventListener('input', debounce(updateCounts, 140));
  $('src').addEventListener('paste', () => {
    const wasEmpty = !$('src').value.trim();
    setTimeout(() => {
      if (!S.autodetect || !wasEmpty) return;
      const guess = detectLang($('src').value);
      if (guess && guess !== S.from && byCode(guess)) {
        S.from = guess; saveSettings(); srcCombo.sync(); syncDir(); hideMeanings();
        toast('detected ' + byCode(guess).n + ' - change it in the picker if wrong');
      }
    }, 80);
  });
  $('detect').addEventListener('click', () => {
    const guess = detectLang($('src').value);
    if (!guess) { toast('not enough text to guess'); return; }
    const e = byCode(guess);
    if (!e) { toast('guessed ' + guess + ', not in the list'); return; }
    S.from = e.c; saveSettings(); srcCombo.sync(); syncDir(); hideMeanings();
    toast('looks like ' + e.n);
  });
  $('clear').addEventListener('click', () => {
    $('src').value = '';
    hideMeanings();
    IMGS.length = 0; drawThumbs();
    RAW = ''; LAST = null;
    setResult('', {}); sheetState('idle');
    updateCounts(); setState('ready', 'ok');
    $('speed').textContent = '-'; $('tokens').textContent = '-';
    $('promptSpeed').textContent = '-'; $('load').textContent = '-';
    $('railMeta').textContent = 'ready';
    $('src').focus();
  });
  $('copy').addEventListener('click', () => copyText(RAW));
  $('raw').addEventListener('click', () => {
    if (!RAW) return;
    const on = $('raw').classList.toggle('on');
    if (on) {
      $('out').classList.remove('rtl');
      $('out').innerHTML = '<pre>' + esc(RAW) + '</pre>';
      $('raw').textContent = 'Proof';
    } else {
      $('raw').textContent = 'Source';
      setResult(RAW, { rtl: langFont(S.to) === 'rtl', keepScroll: true });
    }
  });
  $('verifyBtn').addEventListener('click', checkBack);
  $('meanToggle').addEventListener('click', () => meaningOpen(!MEAN.open));
  $('meanRefresh').addEventListener('click', () => { if (!MEAN.busy) startMeanings(); });
  $('meanGroups').addEventListener('click', (e) => {
    const retry = e.target.closest('[data-act="retry"]');
    if (retry) { startMeanings(); return; }
    const row = e.target.closest('.mrow');
    if (!row) return;
    adoptSense(Number(row.dataset.g), Number(row.dataset.r), e.detail === 0);
  });
  $('speak').addEventListener('click', speak);
  $('readSrc').addEventListener('click', readSource);
  $('toInput').addEventListener('click', () => {
    if (!RAW) return;
    hideMeanings();
    $('src').value = RAW;
    const a = S.from; S.from = S.to; S.to = a;
    saveSettings(); srcCombo.sync(); tgtCombo.sync(); syncDir();
    updateCounts();
    setState('moved to the source column', 'ok');
    toast('answer moved to the input, languages swapped');
    $('src').focus();
  });

  /* export */
  $('exportBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('exportMenu').hidden = !$('exportMenu').hidden;
  });
  $('exportMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-fmt]');
    if (!b) return;
    $('exportMenu').hidden = true;
    exportAs(b.dataset.fmt);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#exportMenu') && !e.target.closest('#exportBtn')) $('exportMenu').hidden = true;
    if (!e.target.closest('.lang')) { srcCombo.close(); tgtCombo.close(); }
  });

  /* panels */
  $('openGloss').addEventListener('click', () => togglePanel('glossary'));
  $('openHist').addEventListener('click', () => togglePanel('history'));
  $('openLog').addEventListener('click', () => togglePanel('log'));
  $('openSet').addEventListener('click', () => togglePanel('settings'));
  $('scrim').addEventListener('click', closePanel);
  $('panelClose').addEventListener('click', closePanel);
  $('panelClose2').addEventListener('click', closePanel);

  /* glossary editing */
  $('glossRows').addEventListener('input', (e) => {
    const row = e.target.closest('.grow');
    if (!row) return;
    const i = Number(row.dataset.i);
    if (!GLOSS[i]) return;
    if (e.target.classList.contains('a')) GLOSS[i].a = e.target.value;
    if (e.target.classList.contains('b')) GLOSS[i].b = e.target.value;
    glossChanged();
  });
  $('glossRows').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const row = e.target.closest('.grow');
    const i = row ? Number(row.dataset.i) : GLOSS.length - 1;
    if (i === GLOSS.length - 1) { GLOSS.push({ a: '', b: '', pin: false }); saveGloss(); drawGlossary(); }
    const next = $('glossRows').querySelector('.grow[data-i="' + (i + 1) + '"] .a');
    if (next) next.focus();
  });
  $('glossRows').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const row = e.target.closest('.grow');
    const i = Number(row.dataset.i);
    if (!GLOSS[i]) return;
    if (act.dataset.act === 'del') { GLOSS.splice(i, 1); saveGloss(); drawGlossary(); }
    if (act.dataset.act === 'pin') { GLOSS[i].pin = !GLOSS[i].pin; saveGloss(); drawGlossary(); }
  });
  $('glossAdd').addEventListener('click', () => {
    GLOSS.push({ a: '', b: '', pin: false });
    saveGloss(); drawGlossary();
    const inputs = $$('#glossRows .grow .a');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('glossClear').addEventListener('click', () => {
    if (!GLOSS.length) return;
    if (!confirm('Remove every glossary term?')) return;
    GLOSS = []; saveGloss(); drawGlossary();
  });
  $('glossExport').addEventListener('click', () => {
    download('verso-glossary.json', JSON.stringify(GLOSS, null, 2), 'application/json');
  });
  $('glossImport').addEventListener('click', () => $('glossFile').click());
  $('glossFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const arr = JSON.parse(await f.text());
      if (!Array.isArray(arr)) throw new Error('expected a list');
      GLOSS = arr.filter((g) => g && typeof g.a === 'string')
        .map((g) => ({ a: String(g.a), b: String(g.b || ''), pin: !!g.pin }));
      saveGloss(); drawGlossary();
      toast(GLOSS.length + ' terms imported');
    } catch (err) { toast('import failed: ' + err.message); }
    e.target.value = '';
  });

  /* history */
  $('histList').addEventListener('click', (e) => {
    const row = e.target.closest('.hrow');
    if (row) restoreHistory(Number(row.dataset.i));
  });
  $('histList').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const row = e.target.closest('.hrow');
      if (row) { e.preventDefault(); restoreHistory(Number(row.dataset.i)); }
    }
  });

  /* settings */
  const bind = (id, key, cast, after) => {
    $(id).addEventListener('change', () => {
      let v = $(id).value;
      if (cast) v = cast(v);
      S[key] = v;
      saveSettings();
      if (after) after(v);
    });
  };
  bind('setHost', 'host', (v) => String(v).trim().replace(/\/+$/, ''), () => { hideMeanings(); pingServer(); });
  bind('setModel', 'model', null, () => hideMeanings());
  bind('setDModel', 'dmodel');
  bind('setTemp', 'temp', (v) => clamp(parseFloat(v) || 0, 0, 2));
  bind('setCtx', 'ctx', (v) => clamp(parseInt(v, 10) || 8192, 512, 131072));
  bind('setMax', 'maxtok', (v) => String(v).trim());
  bind('setKeep', 'keep', (v) => String(v).trim() || '30m');
  bind('setTone', 'tone');
  $('setVoice').addEventListener('change', () => { S.voice = $('setVoice').value; saveSettings(); drawVox(); });
  document.querySelectorAll('.voxb').forEach((b) => b.addEventListener('click', () => {
    S.voice = b.dataset.v;
    saveSettings();
    $('setVoice').value = S.voice;
    drawVox();
    if (TTS.on) ttsStop();
  }));
  $('setRate').addEventListener('input', () => {
    S.rate = clamp(parseFloat($('setRate').value) || 1, 0.6, 1.4);
    $('rateVal').textContent = S.rate.toFixed(2) + '\u00d7';
  });
  $('setRate').addEventListener('change', saveSettings);
  $('ttsTest').addEventListener('click', () => ttsTest());
  $('setWarm').addEventListener('change', () => { S.warm = $('setWarm').checked; saveSettings(); });
  $('setUnload').addEventListener('change', () => { S.unload = $('setUnload').checked; saveSettings(); });
  $('setDetect').addEventListener('change', () => { S.autodetect = $('setDetect').checked; saveSettings(); });
  $('ping').addEventListener('click', () => { S.host = $('setHost').value.trim().replace(/\/+$/, ''); saveSettings(); pingServer(); });
  $('dataExport').addEventListener('click', () => {
    const dump = { app: 'verso', at: new Date().toISOString(), settings: S, glossary: GLOSS, memory: TM, history: HIST, log: LOG };
    download('verso-bench-' + stamp() + '.json', JSON.stringify(dump, null, 2), 'application/json');
  });
  $('dataWipe').addEventListener('click', () => {
    if (!confirm('Wipe translation memory, history and the request log? The glossary stays.')) return;
    TM = {}; HIST = []; LOG = [];
    saveMemory(); saveHistory(); saveLog();
    drawHistory(); drawLog();
    toast('history, memory and log wiped');
  });

  /* theme */
  $('theme').addEventListener('click', () => {
    S.theme = themeNow() === 'ink' ? 'paper' : 'ink';
    saveSettings(); applyTheme();
  });

  /* images */
  $('attach').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', (e) => {
    Array.from(e.target.files || []).forEach(addImage);
    e.target.value = '';
  });
  $('thumbs').addEventListener('click', (e) => {
    const b = e.target.closest('b[data-i]');
    if (!b) return;
    IMGS.splice(Number(b.dataset.i), 1);
    drawThumbs();
  });
  ['dragover', 'dragenter'].forEach((ev) => document.addEventListener(ev, (e) => {
    e.preventDefault(); document.body.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => {
    if (ev === 'drop' || e.target === document.documentElement) document.body.classList.remove('dragging');
  }));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (/^image\//.test(f.type)) addImage(f);
    else loadDocFile(f);
  });
  document.addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (/^image\//.test(it.type)) {
        const f = it.getAsFile();
        if (f) { e.preventDefault(); addImage(f); return; }
      }
    }
  });

  /* document */
  $('docDrop').addEventListener('click', () => $('fileDoc').click());
  $('fileDoc').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) loadDocFile(f);
    e.target.value = '';
  });

  /* keys overlay */
  $('openKeys').addEventListener('click', () => {
    $('keys').classList.add('open');
    $('keys').setAttribute('aria-hidden', 'false');
  });
  $('keysClose').addEventListener('click', () => {
    $('keys').classList.remove('open');
    $('keys').setAttribute('aria-hidden', 'true');
  });
  document.addEventListener('click', (e) => {
    if ($('keys').classList.contains('open') && !e.target.closest('#keys') && !e.target.closest('#openKeys')) {
      $('keys').classList.remove('open');
      $('keys').setAttribute('aria-hidden', 'true');
    }
  });

  /* keyboard */
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || '').toUpperCase());
    if (e.key === 'Escape') {
      if (TTS.on) { ttsStop(); return; }
      if ($('keys').classList.contains('open')) { $('keys').classList.remove('open'); return; }
      if (panelView) { closePanel(); return; }
      if (busy) { userStop = true; setState('stopping', 'run'); if (AC) AC.abort(); }
      return;
    }
    if (!mod) return;
    if (e.key === 'Enter') { e.preventDefault(); runTranslate(false); return; }
    const k = e.key.toLowerCase();
    if (k === 's' && !typing) { e.preventDefault(); $('swap').click(); }
    else if (k === 'g') { e.preventDefault(); togglePanel('glossary'); }
    else if (k === 'h') { e.preventDefault(); togglePanel('history'); }
    else if (k === ',') { e.preventDefault(); togglePanel('settings'); }
    else if (k === 'r' && e.shiftKey) {
      e.preventDefault();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations()
          .then((rs) => Promise.all(rs.map((r) => r.unregister())))
          .then(() => caches.keys())
          .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
          .then(() => location.reload())
          .catch(() => location.reload());
      } else location.reload();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (busy) { e.preventDefault(); e.returnValue = ''; }
  });
}

function debounce(fn, ms) {
  let t = null;
  return function () {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}

async function boot() {
  const qTheme = new URLSearchParams(location.search).get('theme');
  if (qTheme === 'ink' || qTheme === 'paper') S.theme = qTheme;
  applyTheme();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  $('runKbd').textContent = mac ? '\u2318 \u21B5' : 'Ctrl \u21B5';
  srcCombo.sync(); tgtCombo.sync(); syncDir();
  applyMode(S.mode || 'tr');
  setActions(false);
  wire();
  updateCounts();
  fillSettings();
  ttsInfo();
  setState('ready', 'ok');
  $('logExport').addEventListener('click', exportLog);
  drawGlossary(); drawHistory(); drawLog();
  const ok = await pingServer();
  if (!ok) {
    $('out').innerHTML = '<span class="ph">The bench is set, but no server answers at <b>' + esc(apiBase()) +
      '</b>.<br><br>Start it with <kbd>windows\\6-gui.bat</kbd> or <kbd>linux/serve.sh</kbd>, ' +
      'then press Settings &rarr; Test connection.</span>';
  }
  const noSw = new URLSearchParams(location.search).has('nosw');
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    if (noSw) {
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    } else {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
  setInterval(async () => {
    if (busy || document.hidden) return;
    try {
      const ps = await loadedModels();
      if (ps.length) $('modelChip').textContent = ps[0].name;
    } catch (e) { /* ignore */ }
  }, 30000);
}

boot();
