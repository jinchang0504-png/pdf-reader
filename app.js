import * as pdfjs from './vendor/pdf.min.mjs';
import { createTouchFilter, FINGER_SIZE, zone, inkBox, bookCrop, pageCrop, paragraphs, spaces, flow, PAGE, glyphs, rawText, findIn, strokePath, nibRadii, nibPath, rubs, nearest, lineBoxes, LIMITS } from './touch.js';

const $ = id => document.getElementById(id);
const url = p => new URL(p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = url('vendor/pdf.worker.min.mjs');

const prefs = { bg: 'white', font: 22, color: 'yellow', pen: 'ball', selected: '', paper: false, lock: true, palm: 'normal', penOnly: false, log: false, taught: false,
  kinds: [],
  ...JSON.parse(localStorage.getItem('pdf-reader-prefs') || '{}') };
// An earlier version came with four kinds the user did not want. Renamed ones are the user's own and stay.
prefs.kinds = prefs.kinds.filter(k => !['k0소설', 'k1경제', 'k2인문', 'k3자기계발'].includes(k.id + k.name));
const savePrefs = () => localStorage.setItem('pdf-reader-prefs', JSON.stringify(prefs));

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

// ---------- storage: book info and PDF files, on this device only ----------
const dbReady = new Promise((ok, no) => {
  const r = indexedDB.open('pdf-reader', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('books', { keyPath: 'id' });
    r.result.createObjectStore('files');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function db(mode, work) {
  const tx = (await dbReady).transaction(['books', 'files'], mode);
  const req = work(tx.objectStore('books'), tx.objectStore('files'));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}
const saveBook = b => db('readwrite', books => books.put(b));

// ---------- PDF ----------
const openPdf = async blob => pdfjs.getDocument({
  data: new Uint8Array(await blob.arrayBuffer()),
  cMapUrl: url('vendor/cmaps/'), cMapPacked: true, // Korean and Japanese fonts need these
  standardFontDataUrl: url('vendor/standard_fonts/'),
  wasmUrl: url('vendor/wasm/'),
});

async function drawCanvas(pdf, n, width) {
  const page = await pdf.getPage(n);
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

async function measure(pdf, n) {
  const c = await drawCanvas(pdf, n, 360);
  return inkBox(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}

const coverOf = async pdf => (await drawCanvas(pdf, 1, 640)).toDataURL('image/jpeg', 0.82);

async function addFile(file) {
  const task = await openPdf(file);
  try {
    const pdf = await task.promise;
    const boxes = [];
    const count = Math.min(10, pdf.numPages);
    for (let i = 0; i < count; i++) {
      // Alternate odd and even pages: books often give them different margins.
      const n = 1 + Math.floor((i + 0.5) * pdf.numPages / count);
      boxes.push(await measure(pdf, Math.min(pdf.numPages, n % 2 === i % 2 ? n : n + 1)));
    }
    const book = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2),
      name: file.name.replace(/\.pdf$/i, ''), pages: pdf.numPages, page: 1, step: 0,
      crop: bookCrop(boxes), z: 1, x: 0, spread: true, opened: Date.now(),
      cover: await coverOf(pdf), sharp: true,
    };
    await db('readwrite', (books, files) => { files.put(file, book.id); books.put(book); });
    prefs.selected = book.id; // a new book arrives face-out
    savePrefs();
  } finally { task.destroy(); }
}

// ---------- shelf ----------
let shelf = null, onShelf = [];
const chosen = () => onShelf.find(b => b.id === prefs.selected);
function showChoice() {
  const b = chosen();
  $('choice').hidden = !b;
  if (!b) return;
  $('choiceName').textContent = b.name;
  $('choiceInfo').textContent = `${b.page} / ${b.pages}쪽` + (b.mark ? ` · 책갈피 ${b.mark.page}쪽` : '');
  const kind = (id, name) => Object.assign(document.createElement('button'), { textContent: name, onclick: () => id ? putIn(b, id) : addKind(b) });
  $('kindPick').replaceChildren(...prefs.kinds.map(k => { const el = kind(k.id, k.name); el.setAttribute('aria-pressed', k.id === b.kind); return el; }), kind('', '+ 새 종류'));
}
function choose(id) {
  prefs.selected = id;
  savePrefs();
  showChoice();
  shelf?.select(id);
}
async function showShelf() {
  onShelf = (await db('readonly', books => books.getAll())) // in the order the user gave them, new books last
    .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.id < b.id ? -1 : 1));
  const known = new Set(prefs.kinds.map(k => k.id)), loose = onShelf.filter(b => !known.has(b.kind));
  const kinds = prefs.kinds.map(k => ({ ...k, books: onShelf.filter(b => b.kind === k.id) }));
  if (loose.length) kinds.unshift({ id: '', name: prefs.kinds.length ? '분류 전' : '', books: loose });
  if (!chosen()) prefs.selected = [...onShelf].sort((a, b) => b.opened - a.opened)[0]?.id || '';
  $('empty').hidden = onShelf.length > 0;
  showChoice();
  try {
    if (shelf === null) shelf = (await import('./shelf3d.js')).createShelf($('case'), { pick: choose, open: openFrom, move: moved, label: editKind });
    const covers = new Map(await Promise.all(onShelf.map(async b => {
      const img = new Image();
      img.src = b.cover;
      await img.decode().catch(() => {});
      return [b.id, img.naturalWidth ? img : null];
    })));
    if (!$('reader').hidden) return;
    editor.hidden = true;
    $('shelf').append(editor); // out of the shelves before they are rebuilt
    await shelf.set(kinds, covers, prefs.selected, innerHeight - 154);
  } catch (e) { // no 3D on this device: plain covers
    console.error(e);
    shelf = false;
    $('case').className = 'plain';
    $('case').replaceChildren(...onShelf.map(b => {
      const el = document.createElement('button'), img = new Image();
      img.src = b.cover;
      img.alt = '';
      el.append(img, b.name);
      el.onclick = () => { choose(b.id); openBook(b.id); };
      return el;
    }));
  }
}

// ---------- kinds of books: one shelf each ----------
async function moved(list) { // every book in its new order, with the kind of its shelf
  const changed = list.flatMap(([id, kind], order) => {
    const b = onShelf.find(b => b.id === id);
    return !b || b.kind === kind && b.order === order ? [] : [Object.assign(b, { kind, order })];
  });
  await db('readwrite', books => { for (const b of changed) books.put(b); });
  await showShelf();
}
async function putIn(b, kind) {
  delete b.order; // last on its new shelf
  b.kind = kind;
  await saveBook(b);
  $('kindPick').hidden = true;
  await showShelf();
  document.querySelector(`[data-id="${b.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
const editor = $('kindEdit'), nameBox = $('kindName'); // the editor moves into the shelf it belongs to
let editing;
function editKind(id) {
  const i = prefs.kinds.findIndex(k => k.id === id), row = document.querySelector(`.plank[data-kind="${id}"]`);
  if (!row) return;
  editing = prefs.kinds[i];
  nameBox.value = editing.name;
  $('kindUp').disabled = i === 0;
  $('kindDown').disabled = i === prefs.kinds.length - 1;
  row.append(editor);
  editor.hidden = false;
  row.scrollIntoView({ block: 'nearest' });
}
function keepName() {
  const name = nameBox.value.trim();
  if (name) editing.name = name;
  savePrefs();
}
function closeKind() {
  if (editor.hidden) return;
  editor.hidden = true;
  keepName();
  return showShelf();
}
async function addKind(b) {
  const id = 'k' + Date.now();
  prefs.kinds.push({ id, name: '새 종류' });
  savePrefs();
  await (b ? putIn(b, id) : showShelf());
  editKind(id);
  nameBox.focus();
  nameBox.select();
}
async function shiftKind(by) {
  keepName();
  const i = prefs.kinds.indexOf(editing), { id } = editing;
  prefs.kinds.splice(i + by, 0, ...prefs.kinds.splice(i, 1));
  savePrefs();
  await showShelf();
  editKind(id);
}
$('addKind').onclick = () => addKind();
$('kindUp').onclick = () => shiftKind(-1);
$('kindDown').onclick = () => shiftKind(1);
$('kindDone').onclick = closeKind;
nameBox.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) closeKind(); };
$('kindDelete').onclick = () => {
  const n = onShelf.filter(b => b.kind === editing.id).length;
  prefs.kinds = prefs.kinds.filter(k => k !== editing);
  savePrefs();
  editor.hidden = true;
  showShelf();
  toast(`${editing.name}을(를) 지웠어요` + (n ? `. 책 ${n}권은 분류 전 칸에 있어요` : ''));
};
document.addEventListener('pointerdown', e => {
  if (!editor.hidden && !editor.contains(e.target)) closeKind();
  if (!$('choice').contains(e.target) && !$('kindPick').contains(e.target)) $('kindPick').hidden = true;
}, true);
$('choiceKind').onclick = () => { $('kindPick').hidden = !$('kindPick').hidden; };

// The name in the bottom bar turns into a text box in place.
const bookName = $('bookName'), naming = () => $('choice').classList.contains('naming');
$('rename').onclick = () => {
  bookName.value = chosen().name;
  $('choice').classList.add('naming');
  $('kindPick').hidden = true;
  bookName.focus();
  bookName.select();
};
async function keepBookName() {
  if (!naming()) return;
  $('choice').classList.remove('naming');
  const b = chosen(), name = bookName.value.trim();
  if (!b || !name || name === b.name) return;
  await saveBook({ ...b, name }); // a copy: the shelf compares with the old one to see that it must redraw
  await showShelf();
}
bookName.onblur = () => keepBookName().catch(e => { console.error(e); toast('이름을 저장하지 못했어요'); });
bookName.onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Escape') bookName.value = '';
  if (['Enter', 'Escape'].includes(e.key)) bookName.blur();
};
$('nameDone').onmousedown = e => e.preventDefault(); // keep the focus until the click arrives
$('nameDone').onclick = () => bookName.blur();

$('choiceOpen').onclick = () => openBook(prefs.selected);
$('choiceDrop').onclick = async () => {
  const b = chosen();
  if (!confirm(`"${b.name}"을(를) 책장에서 뺄까요? 읽던 위치, 하이라이트, 메모, 손글씨도 사라져요. 원본 파일은 그대로 남아요.`)) return;
  await db('readwrite', (books, files) => { books.delete(b.id); files.delete(IDBKeyRange.bound(b.id, b.id + '/\uffff')); }); // the file and its handwriting
  prefs.selected = '';
  showShelf();
};

// The chosen book comes up to the reader, then its cover swings open.
async function openFrom(id, rect) {
  const fly = $('fly'), b = chosen();
  if (!fly.hidden) return;
  fly.style.backgroundImage = `url(${b.cover})`;
  fly.hidden = false;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const grow = fly.animate([{ transform: `translate(${rect.left}px,${rect.top}px) scale(${rect.width / innerWidth},${rect.height / innerHeight})` }, { transform: 'none' }],
    { duration: still ? 1 : 420, easing: 'cubic-bezier(.45,.05,.2,1)', fill: 'both' });
  await Promise.all([grow.finished, openBook(id)]);
  if (pdf) await fly.animate([{ transform: 'perspective(2200px) rotateY(0)' }, { transform: 'perspective(2200px) rotateY(-100deg)' }],
    { duration: still ? 1 : 520, easing: 'ease-in-out' }).finished;
  fly.hidden = true;
}

$('add').onclick = () => $('file').click();
$('file').onchange = async () => {
  const files = [...$('file').files];
  $('file').value = '';
  navigator.storage?.persist?.(); // only exists on HTTPS
  for (const f of files) {
    toast(`${f.name} 여는 중`);
    try { await addFile(f); toast('추가했어요'); }
    catch (e) {
      console.error(e);
      toast(e.name === 'PasswordException' ? `${f.name}: 암호가 걸린 PDF라 열 수 없어요`
        : e.name === 'QuotaExceededError' ? '저장 공간이 부족해요' : `${f.name}: 열 수 없는 파일이에요`);
    }
  }
  showShelf();
};

// ---------- reader ----------
let book, task, pdf, boxes, cache, chars, seq = 0;
const stage = $('stage');
const PAD = 20; // white space beside the text when the page looks like paper in a book
const size = () => ({ W: stage.clientWidth, H: stage.clientHeight });
const wide = () => { const { W, H } = size(); return W > H && book.spread; };
const spreadOn = () => wide() && !book.text; // text view flows into two columns instead
// In a spread the cover stands alone, then 2-3, 4-5, and so on.
const shown = p => !spreadOn() || p === 1 ? [p] : [p - p % 2, p - p % 2 + 1].filter(n => n <= book.pages);

async function openBook(id) {
  let next, b;
  try {
    let blob;
    [b, blob] = await Promise.all([db('readonly', s => s.get(id)), db('readonly', (_, f) => f.get(id))]);
    next = await openPdf(blob);
    pdf = await next.promise;
    book = b;
  } catch (e) { console.error(e); next?.destroy(); return toast('책을 열 수 없어요'); }
  task = next;
  boxes = new Map();
  cache = new Map();
  chars = new Map();
  texts = [];
  reads = new Map();
  runs = new Map();
  hand = new Map();
  undos = [];
  toc = hit = null;
  $('word').value = '';
  book.notes ||= [];
  book.opened = Date.now();
  prefs.last = id;
  sessionStorage.removeItem('pdf-reader-at');
  $('slider').max = book.pages;
  prefs.selected = id;
  shelf?.pause();
  $('shelf').hidden = $('kindPick').hidden = true;
  $('reader').hidden = false;
  $('hint').hidden = prefs.taught;
  if (!history.state?.reading) history.pushState({ reading: true }, ''); // Android's back gesture returns to the shelf
  applyPrefs();
  stayAwake();
  await show();
  if (!b.sharp) coverOf(pdf).then(c => { b.cover = c; b.sharp = true; return saveBook(b); }).catch(() => {}); // books added before the 3D shelf
}

function closeBook() {
  if (!task) return;
  seq++;
  task.destroy();
  task = pdf = null;
  letSleep();
  moving = null;
  views = [];
  stage.replaceChildren();
  $('leaf').replaceChildren();
  closeMenu();
  setWriting(false);
  $('zoom').hidden = $('popup').hidden = $('placing').hidden = true;
  $('reader').hidden = true;
  $('shelf').hidden = false;
  sessionStorage.setItem('pdf-reader-at', 'shelf'); // a refresh stays on the shelf, a new start opens the last book
  tint();
  if (document.fullscreenElement) document.exitFullscreen();
  showShelf();
}
// The screen stays on while a book is open, until ten minutes pass without a touch.
let awake = null, sleepTimer;
function stayAwake() {
  clearTimeout(sleepTimer);
  if (!pdf || document.hidden) return;
  sleepTimer = setTimeout(letSleep, 600000);
  awake ??= navigator.wakeLock?.request('screen').then(lock => { lock.onrelease = () => { awake = null; }; return lock; }, () => { awake = null; });
}
function letSleep() { clearTimeout(sleepTimer); awake?.then(lock => lock?.release()); }
addEventListener('pointerdown', stayAwake, true);
document.addEventListener('visibilitychange', stayAwake); // the browser drops the lock whenever the app is hidden
addEventListener('popstate', closeBook);
$('back').onclick = () => history.back();

// Android paints its own strips at the top and bottom of the screen in these colours, so they follow what is shown.
function tint() {
  const reader = $('reader');
  const c = reader.hidden || reader.dataset.look ? '#1d120b' : getComputedStyle(reader).getPropertyValue('--paper').trim();
  document.body.style.background = document.querySelector('meta[name=theme-color]').content = c;
}

// Size of a page at zoom 1, where the cropped page just fits its box.
async function layout(n) {
  const page = await pdf.getPage(n);
  if (!boxes.has(n)) boxes.set(n, await measure(pdf, n));
  const crop = pageCrop(book.crop, boxes.get(n));
  const { W, H } = size();
  const boxW = spreadOn() ? W / 2 : W;
  const v = page.getViewport({ scale: 1 });
  const cw = v.width * (crop[2] - crop[0]), ch = v.height * (crop[3] - crop[1]);
  const pad = prefs.paper ? PAD : 0;
  const fit = Math.min((boxW - 2 * pad) / cw, (H - pad) / ch);
  return { page, crop, fit, w: cw * fit, h: ch * fit, boxW, H };
}
const zoomNow = () => spreadOn() || book.text ? 1 : book.z;
const OVERLAP = 60; // px repeated between two screens of a zoomed page
const steps = L => Math.max(1, Math.ceil((L.h * zoomNow() - L.H - 2) / (L.H - OVERLAP)) + 1);

function render(n) {
  const { W, H } = size();
  const key = [n, W, H, zoomNow(), spreadOn(), prefs.paper].join();
  if (!cache.has(key)) {
    const job = (async () => {
      const L = await layout(n);
      const z = zoomNow();
      // Keep canvases under ~16 megapixels so the tablet does not run out of memory.
      const dpr = Math.min(devicePixelRatio || 1, Math.sqrt(16e6 / (L.w * L.h * z * z)));
      const scale = L.fit * z * dpr;
      const full = L.page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(L.w * z * dpr);
      canvas.height = Math.round(L.h * z * dpr);
      const viewport = L.page.getViewport({ scale, offsetX: -L.crop[0] * full.width, offsetY: -L.crop[1] * full.height });
      await Promise.all([L.page.render({ canvas, viewport }).promise, loadHand(n)]);
      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      const over = document.createElement('div');
      over.className = 'over';
      sheet.append(canvas, over);
      return { n, canvas, sheet, over, L };
    })();
    job.catch(() => cache.delete(key));
    cache.set(key, job);
    if (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

function place(v, i, count) {
  const { sheet, L } = v;
  const z = zoomNow(), w = L.w * z, h = L.h * z;
  const { W } = size();
  if (spreadOn() && prefs.paper) { i = v.n % 2; count = 2; } // odd pages lie on the right, also when alone
  const left = count === 2 ? i * L.boxW + (L.boxW - w) / 2 : (W - w) / 2 + (spreadOn() || book.text ? 0 : book.x * W);
  const top = h <= L.H + 2 ? (L.H - h) / 2 : -Math.min(book.step * (L.H - OVERLAP), h - L.H);
  const { z: k, x, y } = near || { z: 1, x: 0, y: 0 };
  v.box = { left: x + left * k, top: y + top * k, w: w * k, h: h * k };
  Object.assign(sheet.style, { width: w * k + 'px', height: h * k + 'px', left: v.box.left + 'px', top: v.box.top + 'px' });
}

// Text view: the words laid out again at the chosen size, flowing on from page to page. Pages with hardly any
// text stay as pictures. RUN pages at a time are laid out once, unseen, to learn where each screen begins;
// a screen then holds only its own words. Only the last screen of a run can end early.
const RUN = 24;
let reads = new Map(), runs = new Map();
function readPage(n) {
  if (!reads.has(n)) {
    const job = pdf.getPage(n).then(async page => {
      const { items } = await page.getTextContent();
      if (!items.some(it => it.hasEOL && /[가-힣]$/.test(it.str))) return paragraphs(items);
      const ops = await page.getOperatorList();
      const drawn = ops.argsArray.flatMap((a, k) => ops.fnArray[k] === pdfjs.OPS.showText ? a[0].map(g => g?.unicode || '') : []).join('');
      return paragraphs(items, spaces(items, drawn));
    });
    job.catch(() => reads.delete(n));
    reads.set(n, job);
  }
  return reads.get(n);
}
function textBox(paras) {
  const el = document.createElement('div'), { W, H } = size(), pad = Math.round(Math.min(W, H) * 0.05);
  el.className = 'text';
  Object.assign(el.style, { left: pad + 'px', top: pad + 'px', width: W - 2 * pad + 'px', height: H - 2 * pad + 'px',
    columnGap: 2 * pad + 'px', columnCount: wide() ? 2 : 1, fontSize: prefs.font + 'px' });
  el.append(...paras.map(p => {
    const e = document.createElement('p');
    e.textContent = p.text;
    e.style.fontSize = p.scale + 'em';
    return e;
  }));
  return { el, pad };
}
async function textRun(n) {
  const first = n - (n - 1) % RUN, all = [];
  for (let k = first; k < first + RUN && k <= book.pages; k++) all.push(readPage(k));
  const paras = await Promise.all(all), words = k => paras[k - first]?.reduce((sum, p) => sum + p.text.length, 0) >= 20;
  if (!words(n)) return null;
  let from = n, to = n;
  while (words(from - 1)) from--;
  while (words(to + 1)) to++;
  const { W, H } = size(), key = [from, W, H, wide(), prefs.font].join();
  if (!runs.has(key)) {
    const text = flow(paras.slice(from - first, to + 1 - first).map((paras, k) => ({ page: from + k, paras })));
    await document.fonts.ready;
    runs.set(key, { from, to, paras: text, breaks: findBreaks(text) });
    if (runs.size > 6) runs.delete(runs.keys().next().value);
  }
  return runs.get(key);
}
// Where each screen begins: {k: paragraph, at: character in it, key: its number}.
function findBreaks(paras) {
  const { el } = textBox(paras), { W } = size(), range = document.createRange();
  el.style.visibility = 'hidden';
  stage.append(el);
  const zero = stage.getBoundingClientRect().left;
  const screen = (k, at) => {
    range.setStart(el.children[k].firstChild, at);
    range.setEnd(el.children[k].firstChild, at + 1);
    return Math.floor((range.getBoundingClientRect().left - zero) / W);
  };
  const breaks = [{ k: 0, at: 0 }];
  paras.forEach((p, k) => {
    const chars = p.src.flatMap((c, at) => c < 0 ? [] : at); // spaces at a line end have no reliable place
    const last = screen(k, chars.at(-1));
    for (let s = breaks.length; s <= last; s++) {
      let lo = 0, hi = chars.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (screen(k, chars[m]) >= s) hi = m; else lo = m + 1; }
      breaks.push({ k, at: chars[lo] });
    }
  });
  el.remove();
  for (const b of breaks) b.key = paras[b.k].src.slice(b.at).find(c => c >= 0);
  return breaks;
}
const stepOf = (run, key) => Math.max(0, run.breaks.findLastIndex(b => b.key <= key));
function textScreen(run, step) {
  const a = run.breaks[step], b = run.breaks[step + 1] || { k: run.paras.length, at: 0 };
  const paras = run.paras.slice(a.k, b.k + (b.at ? 1 : 0)).map((p, i) => {
    const from = i ? 0 : a.at, to = a.k + i === b.k ? b.at : p.text.length;
    return { ...p, text: p.text.slice(from, to), src: p.src.slice(from, to) };
  });
  const over = document.createElement('div');
  over.className = 'over';
  return { n: Math.floor(a.key / PAGE), over, paras, from: run.from, to: run.to, ...textBox(paras) };
}

const stepAt = (v, { y }) => Math.max(0, Math.floor(((y - v.L.crop[1]) / (v.L.crop[3] - v.L.crop[1]) * v.L.h * zoomNow() - 20) / (v.L.H - OVERLAP)));

// The desk, the book boards and the pages already read (left) and still to come (right).
function drawBody() {
  $('reader').dataset.look = prefs.paper ? spreadOn() || book.text && wide() ? 'spread' : 'single' : '';
  tint();
  if (!prefs.paper) return;
  const done = book.page / book.pages, most = Math.min(13, 4 + book.pages / 40);
  $('body').style.setProperty('--l', 2 + done * most + 'px');
  $('body').style.setProperty('--r', 2 + (1 - done) * most + 'px');
}

// A sheet of paper turning: strips hinged one after another, so the page bends. a is the earlier page, b the later.
function turnLeaf(a, b, dir, done) {
  const { W, H } = size(), two = $('reader').dataset.look === 'spread';
  const hinge = two ? Math.round(W / 2) : 0, N = 12, wide = W - hinge, leaf = $('leaf');
  const dpr = Math.min(1.5, devicePixelRatio || 1);
  const face = (layer, x0, w, cls) => { // the part of a page that falls on one strip
    const f = document.createElement('div');
    f.className = 'face ' + cls;
    f.style.width = w + 1 + 'px';
    for (const el of layer?.children || []) {
      const box = document.createElement('div');
      box.className = 'slice';
      if (el.className === 'sheet') {
        const [l, t, sw, sh] = ['left', 'top', 'width', 'height'].map(k => parseFloat(el.style[k]));
        const from = Math.max(l, x0), to = Math.min(l + sw, x0 + w + 1), top = Math.max(t, 0), bottom = Math.min(t + sh, H);
        if (to <= from || bottom <= top) continue;
        const src = el.firstChild, k = src.width / sw, c = document.createElement('canvas');
        c.width = Math.ceil((to - from) * dpr);
        c.height = Math.ceil((bottom - top) * dpr);
        c.getContext('2d').drawImage(src, (from - l) * k, (top - t) * k, (to - from) * k, (bottom - top) * k, 0, 0, c.width, c.height);
        Object.assign(c.style, { left: from - x0 + 'px', top: top + 'px', width: to - from + 'px', height: bottom - top + 'px' });
        const over = el.lastChild.cloneNode(true);
        Object.assign(over.style, { inset: 'auto', left: l - x0 + 'px', top: t + 'px', width: sw + 'px', height: sh + 'px' });
        f.append(c, over);
      } else {
        Object.assign(box.style, { left: -x0 + 'px', width: W + 'px', height: H + 'px' });
        box.append(el.cloneNode(true));
        f.append(box);
      }
    }
    const shade = document.createElement('i');
    f.append(shade);
    return [f, shade];
  };
  const cast = document.createElement('div');
  cast.className = 'cast';
  cast.style.left = hinge + 'px';
  leaf.replaceChildren(cast);
  const segs = [];
  let parent = leaf;
  for (let i = 0; i < N; i++) {
    const x0 = Math.round(wide * i / N), w = Math.round(wide * (i + 1) / N) - x0;
    const seg = document.createElement('div');
    seg.className = 'seg';
    seg.style.left = (i ? segs[i - 1].w : hinge) + 'px';
    const [front, fs] = face(a, hinge + x0, w, 'front');
    const [back, bs] = face(two ? b : null, hinge - x0 - w - 1, w, 'back');
    seg.append(front, back);
    parent.append(seg);
    segs.push({ seg, fs, bs, w });
    parent = seg;
  }
  a.style.zIndex = 1; // a covers b on the left half only (nothing at all when one page fills the book)
  a.style.clipPath = two ? 'inset(0 50% 0 0)' : 'inset(0 100% 0 0)';
  const began = performance.now(), time = 640;
  let raf;
  const draw = now => {
    const p = Math.min(1, (now - began) / time), e = p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2;
    const t = dir > 0 ? e : 1 - e;
    // The free edge leads while the page is lifted and lags while it falls.
    const base = -180 * t ** 1.15, bend = -125 * Math.sin(Math.PI * t) * Math.cos(Math.PI * t * 0.92) / N;
    let sum = 0, before = 0;
    const ink = v => `rgba(36,22,10,${v.toFixed(3)})`;
    segs.forEach(({ seg, fs, bs }, i) => {
      const turn = i ? bend : base;
      sum += turn;
      seg.style.transform = `rotateY(${turn}deg)`;
      const tilt = Math.sin(Math.min(180, Math.max(0, -sum)) * Math.PI / 180);
      if (!i) before = tilt;
      fs.style.background = `linear-gradient(90deg,${ink(before * 0.3)},${ink(tilt * 0.3)})`; // blends into the next strip
      bs.style.background = `linear-gradient(270deg,${ink(before * 0.24)},${ink(tilt * 0.24)})`;
      before = tilt;
    });
    cast.style.opacity = Math.sin(Math.PI * Math.min(1, t * 1.1));
    if (p < 1) raf = requestAnimationFrame(draw); else done();
  };
  draw(began);
  return () => { cancelAnimationFrame(raf); leaf.replaceChildren(); a.style.zIndex = a.style.clipPath = ''; };
}

let views = [], stepCount = 1, moving = null;
function settle() { // end a running page turn at once
  if (!moving) return;
  const { stop, old } = moving;
  moving = null;
  stop();
  old.remove();
}

// dir: 1 or -1 animates a page turn, 0 just redraws.
// seek: {page, y, i} scrolls to that spot. In text view book.at.key is the character being read (page * PAGE + number),
// so the place stays when the letters change size.
async function show(dir = 0, seek = null) {
  const my = ++seq;
  if (near) setNear(null);
  try {
    let pages = shown(book.page);
    if (hit && !pages.includes(hit.page)) hit = null;
    const run = book.text && await textRun(book.page);
    const next = run ? null : await Promise.all(pages.map(render));
    if (my !== seq || !pdf) return;
    settle();
    let text = null;
    if (run) {
      stepCount = run.breaks.length;
      const at = seek?.i >= 0 ? (seek.page ?? book.page) * PAGE + seek.i : book.at?.page === book.page ? book.at.key : book.page * PAGE;
      if (!dir) book.step = stepOf(run, at);
      book.step = Math.min(book.step, stepCount - 1);
      text = textScreen(run, book.step);
      book.page = text.n;
      book.at = { page: text.n, key: dir ? run.breaks[book.step].key : at };
      pages = [book.page];
    }
    $('popup').hidden = true;
    const old = stage.lastElementChild;
    const samePage = !text && next[0].canvas === views[0]?.canvas && next.length === views.length;
    views = next || [text];
    if (samePage) {
      stepCount = spreadOn() ? 1 : steps(next[0].L);
      if (seek) book.step = stepAt(next[0], seek);
      book.step = Math.min(book.step, stepCount - 1);
      for (const v of views) v.sheet.style.transition = dir ? 'top .22s ease-out' : '';
      views.forEach((v, i) => place(v, i, pages.length));
      drawNotes();
    } else {
      const layer = document.createElement('div');
      layer.className = 'layer';
      layer.append(...views.flatMap(v => v.sheet || [v.el, v.over]));
      if (dir > 0) stage.prepend(layer); else stage.append(layer);
      if (!text) {
        stepCount = spreadOn() ? 1 : steps(next[0].L);
        if (seek) book.step = stepAt(next[0], seek);
        book.step = Math.min(book.step, stepCount - 1);
        for (const v of views) v.sheet.style.transition = '';
        views.forEach((v, i) => place(v, i, pages.length));
      }
      drawNotes(); // before the animation starts, while positions are still
      if (dir && old && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        if (prefs.paper) {
          const m = moving = { old };
          m.stop = turnLeaf(dir > 0 ? old : layer, dir > 0 ? layer : old, dir, () => { if (moving === m) settle(); });
        } else {
        // The upper sheet moves: off to the left going forward, back in from the left going back.
        const frames = [{ transform: 'none' }, { transform: 'translateX(-102%)' }];
        const anim = (dir > 0 ? old : layer).animate(dir > 0 ? frames : frames.reverse(), { duration: 260, easing: 'ease-out', fill: 'both' });
        const m = moving = { stop: () => anim.cancel(), old };
        anim.onfinish = () => { if (moving === m) settle(); };
        }
      } else old?.remove();
    }
    drawBody();
    if (handOn) showPens();
    $('slider').value = book.page;
    $('away').hidden = !book.away;
    if (book.away) $('away').textContent = `← ${book.away.page}쪽으로 돌아가기`;
    $('pageNo').textContent = `${pages.join('-')} / ${book.pages}`;
    $('left').textContent = pages.at(-1) < book.pages ? `${book.pages - pages.at(-1)}쪽 남음` : '마지막 쪽';
    saveBook(book).catch(e => { console.error(e); toast('읽던 위치를 저장하지 못했어요'); });
    for (const v of views) loadChars(v.n).catch(console.error);
    // Draw the neighbours now, so a turn is instant.
    const last = pages.at(-1);
    if (text) {
      for (let n = text.from; n <= Math.min(book.pages, text.to + RUN); n++) readPage(n).catch(() => {});
      // Lay out the neighbouring run before the reader gets there.
      const next = book.step >= stepCount - 3 ? text.to + 1 : book.step < 3 ? text.from - 1 : 0;
      if (next && next <= book.pages) setTimeout(() => { if (my === seq && pdf) textRun(next).catch(() => {}); }, 500);
    } else for (const n of [last + 1, spreadOn() && last + 2, pages[0] - 1]) if (n && n <= book.pages) render(n).catch(() => {});
  } catch (e) {
    if (my === seq) { console.error(e); toast('이 페이지를 그릴 수 없어요'); }
  }
}

let queue = Promise.resolve(); // quick taps run in order
const turn = dir => { queue = queue.then(() => doTurn(dir)).catch(console.error); };
async function doTurn(dir) {
  if (!pdf) return;
  const pages = views[0]?.from ? [views[0].from, views[0].to] : shown(book.page);
  if (dir > 0) {
    if (book.step < stepCount - 1) book.step++;
    else if (pages.at(-1) < book.pages) { book.page = pages.at(-1) + 1; book.step = 0; }
    else return toast('마지막 페이지예요');
  } else if (book.step > 0) book.step--;
  else if (pages[0] > 1) { book.page = pages[0] - 1; book.step = 1e9; } // show() stops at the last screen
  else return;
  if (book.away && (++book.away.turns >= 10 || book.away.page === book.page)) delete book.away;
  await show(dir);
}

// ---------- highlights, memos, bookmark ----------
// book.notes: [{id, page, rects, start, end, quote, color, memo, kind}]. rects are fractions of the whole page.
// A note without rects is the memo of the page itself. book.mark: {page, y, i} is the single bookmark.
const ruler = document.createElement('canvas').getContext('2d');
ruler.font = '20px sans-serif';
function loadChars(n) {
  if (!chars.has(n)) {
    const job = (async () => {
      const page = await pdf.getPage(n);
      const v = page.getViewport({ scale: 1 });
      const { raw, list } = glyphs((await page.getTextContent()).items, s => ruler.measureText(s).width);
      job.done = { raw, list: list.map((g, i) => {
        const [ax, ay] = v.convertToViewportPoint(g.x0, g.y0), [bx, by] = v.convertToViewportPoint(g.x1, g.y1);
        return { i, pos: g.pos, l: Math.min(ax, bx) / v.width, r: Math.max(ax, bx) / v.width,
          t: Math.min(ay, by) / v.height, b: Math.max(ay, by) / v.height };
      }) };
      return job.done;
    })();
    chars.set(n, job);
    job.catch(() => chars.delete(n));
  }
  return chars.get(n);
}

// Character boxes of a view in screen pixels.
function glyphsOn(v) {
  if (v.sheet) {
    const { crop } = v.L, { left, top, w, h } = v.box;
    const X = x => left + (x - crop[0]) / (crop[2] - crop[0]) * w, Y = y => top + (y - crop[1]) / (crop[3] - crop[1]) * h;
    return (chars.get(v.n)?.done?.list || []).map(g => ({ i: g.i, l: X(g.l), r: X(g.r), t: Y(g.t), b: Y(g.b) }));
  }
  if (!v.glyphs) {
    v.glyphs = [];
    const o = stage.getBoundingClientRect();
    const range = document.createRange();
    [...v.el.children].forEach((p, k) => v.paras[k].src.forEach((i, at) => {
      if (i < 0) return;
      range.setStart(p.firstChild, at);
      range.setEnd(p.firstChild, at + 1);
      const q = range.getBoundingClientRect();
      v.glyphs.push({ i, l: q.left - o.left, r: q.right - o.left, t: q.top - o.top, b: q.bottom - o.top });
    }));
  }
  return v.glyphs;
}
const viewAt = x => views.length === 2 && x > size().W / 2 ? views[1] : views[0];
const toPage = (v, x, y) => {
  const { crop } = v.L, { left, top, w, h } = v.box;
  const c = f => Math.min(1, Math.max(0, f));
  return [c(crop[0] + (x - left) / w * (crop[2] - crop[0])), c(crop[1] + (y - top) / h * (crop[3] - crop[1]))];
};

function boxEl(cls, { l, t, r, b }, unit) {
  const e = document.createElement('div');
  e.className = cls;
  Object.assign(e.style, { left: l + unit, top: t + unit, width: r - l + unit, height: b - t + unit });
  return e;
}
function drawNotes() {
  for (const v of views) {
    const here = p => v.sheet ? p === v.n : p >= v.from && p <= v.to;
    const notes = book.notes.filter(n => here(n.page) && n.rects);
    const mark = here(book.mark?.page) ? book.mark : null;
    const els = [];
    const add = (n, rects, unit) => rects.forEach((q, k) => {
      const e = boxEl('hl ' + n.color + (n.memo && k === rects.length - 1 ? ' has-memo' : ''), q, unit);
      e.dataset.id = n.id;
      els.push(e);
    });
    if (v.sheet) {
      const [cl, ct, cr, cb] = v.L.crop;
      const X = x => (x - cl) / (cr - cl) * 100, Y = y => (y - ct) / (cb - ct) * 100;
      for (const n of notes) add(n, n.rects.map(q => ({ l: X(q.l), t: Y(q.t), r: X(q.r), b: Y(q.b) })), '%');
      if (hit?.page === v.n) for (const q of hit.rects) els.push(boxEl('hit', { l: X(q.l), t: Y(q.t), r: X(q.r), b: Y(q.b) }, '%'));
      if (mark) els.push(boxEl('ribbon', { l: 0, r: 100, t: Y(mark.y), b: Y(mark.y) }, '%'));
    } else if (notes.length || mark || here(hit?.page)) {
      const all = glyphsOn(v);
      const some = (page, a, b) => all.filter(g => g.i >= page * PAGE + a && g.i < page * PAGE + b);
      if (here(hit?.page)) for (const q of lineBoxes(some(hit.page, hit.i, hit.end))) els.push(boxEl('hit', q, 'px'));
      for (const n of notes) add(n, lineBoxes(some(n.page, n.start, n.end)), 'px');
      const at = mark && mark.page * PAGE + mark.i;
      const g = mark && at >= all[0]?.i && all.find(g => g.i >= at);
      if (g) {
        const col = v.el.getBoundingClientRect(), width = wide() ? (size().W - 4 * v.pad) / 2 : size().W - 2 * v.pad;
        const l = Math.floor((g.l - v.pad) / (width + 2 * v.pad) + 0.01) * (width + 2 * v.pad) + v.pad;
        if (col.width) els.push(boxEl('ribbon', { l: l - 18, r: l + width, t: g.b, b: g.b }, 'px'));
      }
    }
    if (v.sheet) els.push(...handSvgs(v));
    v.over.replaceChildren(...els);
  }
  $('pageMemo').hidden = !views.some(v => pageNote(v.n));
}
const pageNote = n => book.notes.find(x => x.page === n && !x.rects);
const persist = () => saveBook(book).catch(e => { console.error(e); toast('저장하지 못했어요. 저장 공간을 확인해 주세요'); });

// Pen (or mouse) drags mark text. Fingers never do, because a resting hand drags too.
let drag = null;
function dragBoxes() {
  const { v, x, y, x2, y2 } = drag;
  const all = glyphsOn(v);
  const a = nearest(all, x, y), b = nearest(all, x2, y2);
  if (a && b && a.cost < 160) {
    const start = Math.min(a.box.i, b.box.i), end = Math.max(a.box.i, b.box.i) + 1;
    return { start, end, boxes: lineBoxes(all.filter(g => g.i >= start && g.i < end)) };
  }
  // No text under the pen (scan or picture): mark a plain band.
  return v.sheet && { boxes: [{ l: Math.min(x, x2), r: Math.max(x, x2), t: Math.min(y, y2) - 12, b: Math.max(y, y2) + 12 }] };
}
function onDrag(e, type, X, Y) {
  if (e.pointerType === 'touch') return;
  if (type === 'down') {
    drag = e.button === 0 && !menuOpen() && $('placing').hidden && views.length
      ? { id: e.pointerId, x: X, y: Y, v: viewAt(X), on: false } : null;
    return;
  }
  if (!drag || drag.id !== e.pointerId) return;
  drag.x2 = X;
  drag.y2 = Y;
  if (!drag.on && Math.hypot(drag.x2 - drag.x, drag.y2 - drag.y) > LIMITS.move) { settle(); drag.on = views.includes(drag.v); }
  if (drag.on) {
    const sel = type === 'cancel' ? null : dragBoxes();
    $('preview').className = prefs.color;
    $('preview').replaceChildren(...(type === 'move' && sel ? sel.boxes.map(q => boxEl('hl ' + prefs.color, q, 'px')) : []));
    if (type === 'up' && sel) addHighlight(drag.v, sel).catch(err => { console.error(err); toast('하이라이트를 만들지 못했어요'); });
  }
  if (type !== 'move') drag = null;
}
async function addHighlight(v, sel) {
  if (v.sheet || !(sel.start >= 0)) return addNote(v, v.n, sel);
  const pages = new Map(); // in text view a stroke may run on into the next page: one note for each
  for (const g of glyphsOn(v)) if (g.i >= sel.start && g.i < sel.end) {
    const n = Math.floor(g.i / PAGE), i = g.i % PAGE, p = pages.get(n) || { start: i };
    pages.set(n, { ...p, end: i + 1 });
  }
  for (const [n, part] of pages) await addNote(v, n, part);
}
async function addNote(v, page, { start = -1, end = -1, boxes: drawn }) {
  const note = { id: Date.now() + '-' + page, page, start, end, quote: '', color: prefs.color, memo: '', kind: '' };
  if (start >= 0) {
    const { raw, list } = await loadChars(page);
    note.rects = lineBoxes(list.slice(start, end));
    note.quote = raw.slice(list[start].pos, list[end - 1].pos + 1).replace(/\s+/g, ' ');
  } else note.rects = drawn.map(q => { const [l, t] = toPage(v, q.l, q.t), [r, b] = toPage(v, q.r, q.b); return { l, t, r, b }; });
  book.notes.push(note);
  persist();
  if (!views.includes(v)) return;
  drawNotes();
  openPopup(note);
}

// ---------- handwriting ----------
// Kept page by page in the files store under "<book id>/<page>": [{c: colour, p: [x, y, x, y, ...], w: line width,
// r: half width at every point for pens that follow the pressure, m: 1 for the marker}].
// Both x and y count in 1/10000 of the page width, so strokes stay on their words at any zoom. They may lie outside the page.
let hand = new Map(), undos = [], handOn = false, pen = null;
const NIBS = { ball: ['볼펜', 1], fountain: ['만년필', 1.2], brush: ['붓펜', 1.6], marker: ['형광펜', 7] }; // name, width factor
const WIDTHS = [14, 20, 27, 38, 54]; // in the same unit
if (!NIBS[prefs.pen]) prefs.pen = 'ball'; // the first version kept a colour here
prefs.nibs = { ball: { c: 'black', w: 2 }, fountain: { c: 'black', w: 2 }, brush: { c: 'black', w: 2 }, marker: { c: 'yellow', w: 2 }, ...prefs.nibs }; // each pen keeps its own colour and width
let rubbing = false;
const nibWidth = (kind, w) => WIDTHS[w] * NIBS[kind][1];
// A stroke in any unit. force is the pressure at every point.
function makeStroke(kind, c, w, p, force) {
  const s = { c, w, p };
  if (kind === 'marker') s.m = 1;
  if (kind === 'fountain' || kind === 'brush') s.r = nibRadii(p, force, w, kind === 'brush');
  return s;
}
async function loadHand(n) {
  const all = hand, key = `${book.id}/${n}`;
  if (all.has(n)) return;
  const saved = await db('readonly', (_, files) => files.get(key));
  if (!all.has(n)) all.set(n, saved || []);
}
function setHand(n, strokes) { // strokes are never changed in place, so old lists serve as undo steps
  const had = !!hand.get(n)?.length;
  hand.set(n, strokes);
  const key = `${book.id}/${n}`;
  db('readwrite', (_, files) => { strokes.length ? files.put(strokes, key) : files.delete(key); })
    .catch(e => { console.error(e); toast('손글씨를 저장하지 못했어요. 저장 공간을 확인해 주세요'); });
  if (had !== !!strokes.length) { // the pages listed in 내 노트
    book.hand = (book.hand || []).filter(p => p !== n).concat(strokes.length ? n : []);
    persist();
  }
}
// Where the visible part of a page starts, and how many units one screen pixel is.
function handFrame(v) {
  const [l, t, r, b] = v.L.crop, k = (r - l) * 1e4 / v.box.w;
  const x0 = l * 1e4, y0 = t / (b - t) * v.box.h * k;
  return { x0, y0, k, sx: x0 - v.box.left * k, sy: y0 - v.box.top * k }; // sx, sy: the screen's own corner
}
const svgEl = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const a in attrs) e.setAttribute(a, attrs[a]); return e; };
function strokeEl(s) {
  const e = svgEl('path', {});
  drawStroke(e, s);
  return e;
}
function drawStroke(e, s) {
  e.setAttribute('class', s.c + (s.r ? ' nib' : ''));
  e.setAttribute('d', s.r ? nibPath(s.p, s.r) : strokePath(s.p));
  if (!s.r) e.setAttribute('stroke-width', s.w || 27); // strokes from the first version have no width
}
function handSvgs(v) { // the marker lies under the ink
  const { x0, y0, k } = handFrame(v), viewBox = `${x0} ${y0} ${v.box.w * k} ${v.box.h * k}`;
  v.hand = ['hand marker', 'hand'].map(cls => svgEl('svg', { class: cls, viewBox }));
  for (const s of hand.get(v.n) || []) v.hand[s.m ? 0 : 1].append(strokeEl(s));
  return v.hand;
}
function onWrite(e, type, X, Y) {
  if (type === 'down') {
    settle();
    const v = viewAt(X);
    if (!v?.sheet) return;
    const nib = prefs.nibs[prefs.pen];
    pen = { id: e.pointerId, v, ...handFrame(v), p: [], force: [], kind: prefs.pen, c: nib.c, w: nibWidth(prefs.pen, nib.w), old: hand.get(v.n) || [],
      rub: rubbing || e.button === 2 || e.button === 5 }; // the S Pen's side button also erases
    if (!pen.rub) {
      const svg = svgEl('svg', { class: pen.kind === 'marker' ? 'hand marker' : 'hand' });
      svg.append(pen.line = svgEl('path', {}));
      $('preview').replaceChildren(svg);
    }
  }
  if (!pen || pen.id !== e.pointerId) return;
  const { v, k, sx, sy, p } = pen, o = stage.getBoundingClientRect();
  const more = type === 'move' && e.getCoalescedEvents?.() || [];
  for (const q of more.length ? more : [e]) {
    const x = q.clientX - o.left, y = q.clientY - o.top;
    if (pen.rub) {
      const [px, py] = pen.at || [x, y], n = Math.ceil(Math.hypot(x - px, y - py) / 8) || 1; // a fast pen skips; rub the whole way
      pen.at = [x, y];
      const way = Array.from({ length: n }, (_, i) => [px + (x - px) * (i + 1) / n, py + (y - py) * (i + 1) / n]);
      const now = hand.get(v.n) || [], left = now.filter(s => !way.some(([x, y]) => rubs(s.p, sx + x * k, sy + y * k, 10 * k + (s.w || 27) / 2)));
      if (left.length < now.length) { hand.set(v.n, left); drawNotes(); }
    } else if (!p.length || type === 'move' && Math.hypot(x - p.at(-2), y - p.at(-1)) >= 1) { p.push(x, y); pen.force.push(q.pressure || 0.5); }
  }
  if (pen.line) drawStroke(pen.line, makeStroke(pen.kind, pen.c, pen.w / k, p, pen.force));
  if (type === 'move' || type === 'down') return;
  const { old, rub, kind, c, w, force } = pen;
  pen = null;
  const now = rub ? hand.get(v.n) || [] : [...old, makeStroke(kind, c, w, p.map((q, i) => Math.round((i % 2 ? sy : sx) + q * k)), force)];
  if (!rub && now.at(-1).r) now.at(-1).r = now.at(-1).r.map(q => +q.toFixed(1));
  if (now.length !== old.length) {
    hand.set(v.n, old);
    setHand(v.n, now);
    undos.push({ page: v.n, old });
    if (undos.length > 100) undos.shift();
    showPens();
    if (rub || !v.hand?.[0].isConnected) drawNotes();
    else v.hand[now.at(-1).m ? 0 : 1].append(strokeEl(now.at(-1))); // a full page has a thousand strokes: add only the new one
  }
  $('preview').replaceChildren();
}
// Zoom while writing: two fingertips spread, close or drag. One finger never moves the page, and nothing moves while
// the pen is near, because a resting hand must not. near: a point p of the page as it fits lies at x + p * z.
let near = null, pinch = null, penAt = -Infinity, sharpJob = 0;
const tips = new Map();
function setNear(to, smooth = false) {
  const { W, H } = size();
  near = to && to.z > 1.03 ? { z: to.z, x: clamp(to.x, W * (1 - to.z), 0), y: clamp(to.y, H * (1 - to.z), 0) } : null;
  blunt();
  for (const v of views) if (v.sheet) v.sheet.style.transition = smooth ? 'all .2s ease-out' : '';
  views.forEach((v, i) => { if (v.sheet) place(v, i, views.length); });
  $('nearBtn').hidden = !near;
  if (near) $('nearBtn').textContent = `${Math.round(near.z * 100)}% · 원래대로`;
}
$('nearBtn').onclick = () => setNear(null, true);
function blunt() { // back to the ordinary picture of the page, which is blurred when enlarged
  sharpJob++;
  for (const v of views) if (v.sharp) { v.sharp.remove(); v.sharp = null; v.canvas.style.visibility = ''; }
}
async function sharpen() { // draws just the part on the screen again, at full resolution
  if (!near) return;
  const my = ++sharpJob, { W, H } = size(), dpr = Math.min(2, devicePixelRatio || 1);
  await Promise.all(views.filter(v => v.sheet).map(async v => {
    const { left, top, w, h } = v.box, l = Math.max(0, left), t = Math.max(0, top), r = Math.min(W, left + w), b = Math.min(H, top + h);
    if (r - l < 1 || b - t < 1) return;
    const [cl, ct, cr, cb] = v.L.crop, one = v.L.page.getViewport({ scale: 1 }), scale = w / (cr - cl) / one.width * dpr;
    const viewport = v.L.page.getViewport({ scale, offsetX: (left - l) * dpr - cl * one.width * scale, offsetY: (top - t) * dpr - ct * one.height * scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((r - l) * dpr);
    canvas.height = Math.round((b - t) * dpr);
    Object.assign(canvas.style, { left: l - left + 'px', top: t - top + 'px', width: r - l + 'px', height: b - t + 'px' });
    await v.L.page.render({ canvas, viewport }).promise;
    if (my !== sharpJob) return;
    v.over.before(v.sharp = canvas);
    v.canvas.style.visibility = 'hidden'; // sepia would multiply the two
  }));
}
// Returns true while the touch belongs to the zoom and must not turn pages.
function onPinch(e, type, X, Y) {
  if (e.pointerType === 'pen') penAt = e.timeStamp;
  if (e.pointerType !== 'touch') return false;
  const end = () => { if (pinch?.on) sharpen().catch(console.error); pinch = null; };
  if (type === 'down') {
    tips.set(e.pointerId, { x: X, y: Y, x0: X, y0: Y, palm: e.timeStamp - penAt < LIMITS.penGuard });
    if (tips.size === 1) onPinch.used = false;
    end();
    if (tips.size === 2 && !pen) pinch = { on: false };
  }
  const tip = tips.get(e.pointerId);
  if (!tip) return false;
  if (type === 'move') { tip.x = X; tip.y = Y; }
  if (Math.max(e.width, e.height) > filter.opts.maxSize) tip.palm = true;
  if (pinch && type === 'move') {
    const [a, b] = [...tips.values()], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, d = Math.hypot(a.x - b.x, a.y - b.y);
    if (!pinch.on) {
      if (a.palm || b.palm || e.timeStamp - penAt < LIMITS.penGuard || Math.hypot(a.x0 - b.x0, a.y0 - b.y0) < 60) pinch = null;
      else if ([a, b].some(q => Math.hypot(q.x - q.x0, q.y - q.y0) > 2 * LIMITS.move)) {
        const { z, x, y } = near || { z: 1, x: 0, y: 0 };
        // Measured from where the fingers landed: they report one at a time, so half-way distances are wrong.
        // px, py: the spot held between them.
        pinch = { on: true, d: Math.hypot(a.x0 - b.x0, a.y0 - b.y0), z, px: ((a.x0 + b.x0) / 2 - x) / z, py: ((a.y0 + b.y0) / 2 - y) / z };
        $('toast').hidden = true;
        onPinch.used = true;
      }
    } else {
      const z = clamp(pinch.z * d / pinch.d, 1, 6);
      setNear({ z, x: mx - pinch.px * z, y: my - pinch.py * z });
    }
  }
  if (type === 'up' || type === 'cancel') { tips.delete(e.pointerId); end(); }
  return onPinch.used || !!near;
}
const undoable = () => undos.findLastIndex(u => views.some(v => v.n === u.page));
function showPens() {
  const nib = prefs.nibs[prefs.pen];
  $('nibBtn').textContent = NIBS[prefs.pen][0] + ($('nib').hidden ? ' ▾' : ' ▴');
  $('nibBtn').setAttribute('aria-expanded', !$('nib').hidden);
  $('pens').className = prefs.pen; // the marker has paler colours
  $('rub').setAttribute('aria-pressed', rubbing);
  for (const b of $('pens').querySelectorAll('[data-ink]')) b.setAttribute('aria-pressed', !rubbing && b.dataset.ink === nib.c);
  $('undo').disabled = undoable() < 0;
}
// Pens and widths, each shown by a line drawn with it.
function sample(kind, w, c) {
  const p = [], force = [];
  for (let i = 0; i <= 24; i++) { kind === 'marker' ? p.push(17 + i * 1.6, 16) : p.push(8 + i * 2.35, 16 - 7 * Math.sin(i / 24 * 2 * Math.PI)); force.push(0.15 + 0.6 * Math.sin(i / 24 * Math.PI)); }
  const svg = svgEl('svg', { viewBox: '0 0 72 32', 'aria-hidden': true, class: kind === 'marker' ? 'marker' : '' });
  svg.append(strokeEl(makeStroke(kind, c, nibWidth(kind, w) * 0.08, p, force)));
  return svg;
}
function showNibs() {
  const option = (on, parts, pick, label) => {
    const b = document.createElement('button');
    b.append(...parts);
    if (label) b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', on);
    b.onclick = () => { pick(); rubbing = false; savePrefs(); showNibs(); showPens(); };
    return b;
  };
  const mine = prefs.nibs[prefs.pen];
  $('nibs').replaceChildren(...Object.keys(NIBS).map(kind => option(kind === prefs.pen, [sample(kind, prefs.nibs[kind].w, prefs.nibs[kind].c), NIBS[kind][0]], () => { prefs.pen = kind; })));
  $('widths').replaceChildren(...WIDTHS.map((_, w) => option(w === mine.w, [sample(prefs.pen, w, mine.c)], () => { mine.w = w; }, `굵기 ${w + 1}`)));
}
function openNibs(on) {
  if ($('nib').hidden === !on) return;
  $('nib').hidden = !on;
  if (on) {
    $('toast').hidden = true; // it would lie over the pens
    showNibs();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) $('nib').animate([{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 -30px 0)' }], { duration: 200, easing: 'ease-out' });
  }
  showPens();
}
$('nibBtn').onclick = () => {
  if (!rubbing) return openNibs($('nib').hidden);
  rubbing = false; // from the eraser back to the pen
  showPens();
};
$('rub').onclick = () => { rubbing = true; openNibs(false); showPens(); };
function setWriting(on) {
  handOn = on;
  rubbing = false;
  openNibs(false);
  $('popup').hidden = true;
  $('pens').hidden = !on;
  $('strip').classList.toggle('writing', on);
  tips.clear();
  pinch = null;
  if (!on) { if (near) setNear(null, true); return; }
  showPens();
  if (!$('hint').hidden) { $('hint').hidden = true; prefs.taught = true; savePrefs(); }
  if (book.text) { setText(false); toast('손글씨는 원본 쪽에 써요. 원본으로 바꿨어요'); }
  else toast(prefs.penOnly ? 'S펜으로 써 보세요. 두 손가락으로 벌리면 커져요. 쪽을 넘기려면 완료를 누르세요' : 'S펜으로 써 보세요. 쪽은 손가락으로 넘기고, 두 손가락으로 벌리면 커져요');
}
$('write').onclick = () => setWriting(true);
$('writeDone').onclick = () => setWriting(false);
$('undo').onclick = () => {
  const [u] = undos.splice(undoable(), 1);
  setHand(u.page, u.old);
  showPens(); drawNotes();
};
$('pens').addEventListener('click', e => {
  const b = e.target.closest('[data-ink]');
  if (!b) return;
  prefs.nibs[prefs.pen].c = b.dataset.ink;
  rubbing = false;
  savePrefs(); showPens();
  if (!$('nib').hidden) showNibs();
});

function noteAt(x, y) {
  const o = stage.getBoundingClientRect();
  x += o.left;
  y += o.top;
  const el = [...stage.querySelectorAll('.hl')].find(e => {
    const q = e.getBoundingClientRect();
    return x > q.left - 4 && x < q.right + 4 && y > q.top - 4 && y < q.bottom + 4;
  });
  return el && book.notes.find(n => n.id === el.dataset.id);
}
let picked = null, popTimer;
function openPopup(note) {
  picked = note;
  clearTimeout(popTimer);
  popTimer = setTimeout(() => { $('popup').hidden = true; }, 6000);
  $('popup').hidden = false;
  $('popMemo').textContent = note.memo ? '메모 보기' : '메모 쓰기';
  for (const b of $('popup').querySelectorAll('[data-c]')) b.setAttribute('aria-pressed', b.dataset.c === note.color);
  const spots = [...stage.querySelectorAll(`.hl[data-id="${note.id}"]`)].map(e => e.getBoundingClientRect());
  if (!spots.length) return;
  const { W, H } = size(), w = $('popup').offsetWidth, h = $('popup').offsetHeight;
  const first = spots[0], last = spots.at(-1);
  const top = last.bottom + 12 + h < H ? last.bottom + 12 : Math.max(8, first.top - h - 12);
  Object.assign($('popup').style, { left: Math.min(W - w - 8, Math.max(8, last.left)) + 'px', top: top + 'px' });
}
$('popup').onclick = e => {
  const c = e.target.dataset.c;
  if (!c) return;
  picked.color = prefs.color = c; // the next highlight uses it too
  savePrefs(); persist(); drawNotes(); openPopup(picked);
};
$('popMemo').onclick = () => { $('popup').hidden = true; openMemo(picked); };
$('popDelete').onclick = () => {
  if (picked.memo && !confirm('메모도 함께 지울까요?')) return;
  book.notes = book.notes.filter(n => n !== picked);
  $('popup').hidden = true;
  persist(); drawNotes();
};

// ---------- menu: one bar at the top; what a button holds unfolds right under it ----------
let panel = '';
function openMenu(name = '') {
  if (panel === 'memo' && name !== 'memo') finishMemo();
  panel = name;
  $('popup').hidden = true;
  $('reader').classList.add('menu');
  $('panel').classList.toggle('open', !!name);
  for (const el of $('panelIn').children) if (name) el.hidden = el.id !== name;
  for (const b of $('tools').children) if (b.dataset.p) b.setAttribute('aria-expanded', b.dataset.p === name);
}
function closeMenu() {
  if (panel) openMenu('');
  $('reader').classList.remove('menu');
  document.activeElement?.blur();
}
const menuOpen = () => $('reader').classList.contains('menu');
$('tools').onclick = e => {
  const p = e.target.dataset.p;
  if (!p) return;
  if (p === panel) return openMenu('');
  if (p === 'memo') return memoForPage();
  if (p === 'notes') { only = ''; listNotes(); }
  if (p === 'marks') $('dropMark').hidden = $('goMark').hidden = !book.mark;
  openMenu(p);
  if (p === 'find') openFind();
};
$('lock').onclick = () => {
  prefs.lock = !prefs.lock;
  applyPrefs();
  toast(prefs.lock ? '잠갔어요. 탭하면 넘어가기만 해요' : '풀었어요. 종이를 쓸어내리면 메뉴가 나와요');
};

// Memo: saved on every keystroke, so closing the app never loses it.
let writing = null;
function openMemo(note) {
  if (writing) finishMemo();
  writing = note;
  $('memoQuote').textContent = note.quote || `${note.page}쪽 메모`;
  $('memoText').value = note.memo;
  showKind();
  openMenu('memo');
  $('memoText').focus({ preventScroll: true });
}
function showKind() { for (const b of $('kinds').children) b.setAttribute('aria-pressed', b.dataset.k === writing.kind); }
$('kinds').onclick = e => {
  const k = e.target.dataset.k;
  if (!k) return;
  writing.kind = writing.kind === k ? '' : k;
  showKind(); persist();
};
$('memoText').oninput = () => { writing.memo = $('memoText').value; persist(); };
$('memoDone').onclick = closeMenu;
$('memoDelete').onclick = () => {
  if (writing.memo && !confirm('이 메모를 지울까요?')) return;
  $('memoText').value = writing.memo = writing.kind = '';
  closeMenu();
};
function finishMemo() {
  if (!writing) return;
  if (!writing.memo.trim() && !writing.rects) book.notes = book.notes.filter(n => n !== writing);
  writing = null;
  persist();
  if (pdf) drawNotes();
}
function memoForPage() {
  const n = (views.find(v => pageNote(v.n)) || views[0]).n;
  let note = pageNote(n);
  if (!note) book.notes.push(note = { id: Date.now() + '', page: n, quote: '', memo: '', kind: '' });
  openMemo(note);
}
$('pageMemo').onclick = memoForPage;

// Bookmark: one per book, like a real one. Placing it again moves it.
$('setMark').onclick = () => {
  closeMenu();
  $('placing').hidden = false;
};
$('cancelMark').onclick = () => { $('placing').hidden = true; };
$('dropMark').onclick = () => { closeMenu(); delete book.mark; persist(); drawNotes(); };
async function placeMark(x, y) {
  $('placing').hidden = true;
  const v = viewAt(x);
  if (v.sheet) await loadChars(v.n);
  if (!views.includes(v)) return;
  const hit = nearest(glyphsOn(v), x, y);
  if (hit && (hit.cost < 320 || !v.sheet)) {
    const line = v.sheet ? glyphsOn(v).find(g => Math.abs(g.b - hit.box.b) < (hit.box.b - hit.box.t) / 2) : hit.box;
    const page = v.sheet ? v.n : Math.floor(line.i / PAGE), i = v.sheet ? line.i : line.i % PAGE;
    book.mark = { page, i, y: (await loadChars(page)).list[i].b };
  } else book.mark = { page: v.n, i: 0, y: toPage(v, x, y)[1] };
  persist(); drawNotes();
  toast('책갈피를 꽂았어요');
}
// Leaving the page being read: book.away remembers it until the reader returns or reads on for ten turns.
function leave(page) {
  if (!book.away) { if (page !== book.page) book.away = { page: book.page, step: book.step, at: book.at, turns: 0 }; }
  else if (page === book.away.page) delete book.away;
}
$('away').onclick = () => {
  const { page, step, at } = book.away;
  delete book.away;
  closeMenu();
  $('placing').hidden = true;
  book.page = page;
  book.step = step;
  book.at = at;
  show();
};
function jump(page, spot) {
  closeMenu();
  leave(page);
  book.page = page;
  book.step = 0;
  delete book.at;
  return show(0, spot && { ...spot, page });
}
$('goMark').onclick = () => jump(book.mark.page, book.mark);

// ---------- find: the contents list, or every place the typed word occurs ----------
let texts = [], toc = null, hit = null, hunt = 0, foundTop = 0, wordTimer; // hit: {page, i, end, y, rects}, framed until the page is left
async function readToc(doc) {
  const rows = [];
  const walk = async (items, depth) => {
    for (const it of items || []) {
      try {
        const [ref] = (typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest) || [];
        const page = Number.isInteger(ref) ? ref + 1 : ref && await doc.getPageIndex(ref) + 1;
        if (page) rows.push({ title: it.title.trim(), page, depth });
      } catch { /* an entry that points nowhere */ }
      await walk(it.items, depth + 1);
    }
  };
  await walk(await doc.getOutline().catch(() => null), 0);
  return rows;
}
function foundRow(parts, page, go) {
  const b = document.createElement('button'), text = document.createElement('span'), no = document.createElement('span');
  text.append(...parts);
  no.textContent = page;
  b.append(text, no);
  b.onclick = () => { foundTop = $('found').scrollTop; go(); };
  return b;
}
async function find() {
  const my = ++hunt, doc = pdf, word = $('word').value.trim(), info = $('foundInfo'), list = $('found');
  const stale = () => my !== hunt || pdf !== doc;
  $('wordClear').hidden = !word;
  if (!word) {
    const rows = toc || await readToc(doc);
    if (stale()) return;
    toc = rows;
    info.textContent = rows.length ? '목차' : '이 책에는 목차가 들어 있지 않아요. 찾을 말을 적어 보세요.';
    const now = rows.findLast(r => r.page <= shown(book.page).at(-1));
    list.replaceChildren(...rows.map(r => {
      const b = foundRow([r.title], r.page, () => { hit = null; jump(r.page); });
      b.firstChild.style.paddingLeft = Math.min(r.depth, 3) * 22 + 'px';
      if (r === now) b.className = 'now';
      return b;
    }));
    const here = list.querySelector('.now');
    if (here) list.scrollTop = here.offsetTop - list.offsetTop - list.clientHeight / 3;
    return;
  }
  list.replaceChildren();
  list.scrollTop = 0;
  let count = 0;
  const MOST = 300; // more than anyone scrolls through
  for (let n = 1; n <= doc.numPages && count < MOST; n++) {
    if (texts[n] === undefined) {
      if (n % 10 === 1) info.textContent = `찾는 중 ${n} / ${doc.numPages}쪽`;
      const text = await doc.getPage(n).then(p => p.getTextContent()).then(t => rawText(t.items), () => '');
      if (stale()) return;
      texts[n] = text;
    }
    const places = findIn(texts[n], word).slice(0, MOST - count);
    count += places.length;
    list.append(...places.map(p => {
      const m = document.createElement('mark');
      m.textContent = p.hit;
      return foundRow([p.before, m, p.after], n, () => goHit(n, p).catch(console.error));
    }));
  }
  info.textContent = count >= MOST ? `너무 많아서 앞에서부터 ${MOST}곳만 보여요` : count ? `${count}곳에서 찾았어요`
    : texts.some(t => t?.trim()) ? '이 책에 없는 말이에요' : '글자가 그림으로 된 책(스캔본)이라 찾을 수 없어요';
}
async function goHit(page, { start, end }) {
  const { list } = await loadChars(page);
  const rects = lineBoxes(list.slice(start, end));
  hit = { page, i: start, end, y: rects[0].t, rects };
  await jump(page, hit);
}
function openFind() { // results stay as they were left, the contents list follows the page
  if ($('word').value.trim()) $('found').scrollTop = foundTop;
  else find().catch(console.error);
}
$('word').oninput = () => { $('wordClear').hidden = !$('word').value; clearTimeout(wordTimer); wordTimer = setTimeout(() => { if (pdf) find().catch(console.error); }, 250); };
$('word').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('word').blur(); }; // puts the keyboard away
$('wordClear').onclick = () => { $('word').value = ''; find().catch(console.error); };
$('found').addEventListener('pointerdown', () => $('word').blur());

// Everything written in this book, in page order.
let only = '';
const listed = () => book.notes.filter(n => !only || n.kind === only)
  .sort((a, b) => a.page - b.page || (a.rects?.[0].t ?? -1) - (b.rects?.[0].t ?? -1));
function listNotes() {
  for (const b of $('filter').children) if (b.dataset.k !== undefined) b.setAttribute('aria-pressed', b.dataset.k === only);
  const list = listed();
  if (!only) list.push(...(book.hand || []).map(page => ({ page, memo: '손글씨' })));
  list.sort((a, b) => a.page - b.page);
  $('noNotes').hidden = list.length > 0;
  $('copyNotes').disabled = !listed().length;
  $('noteList').replaceChildren(...list.map(n => {
    const b = document.createElement('button');
    b.className = 'note';
    const line = (cls, text) => { if (!text) return; const e = document.createElement('span'); e.className = cls; e.textContent = text; b.append(e); };
    line('where', `${n.page}쪽${n.kind ? ' · ' + n.kind : ''}`);
    line('quote ' + (n.color || ''), n.quote || (n.rects ? '(그림 부분)' : ''));
    line('memo', n.memo);
    b.onclick = () => { jump(n.page, n.rects && { y: n.rects[0].t, i: n.start }); };
    return b;
  }));
}
$('filter').onclick = e => { if (e.target.dataset.k !== undefined) { only = e.target.dataset.k; listNotes(); } };
$('copyNotes').onclick = async () => {
  const text = `${book.name}\n\n` + listed().map(n => [`[${n.page}쪽${n.kind ? ' ' + n.kind : ''}]`, n.quote && `"${n.quote}"`, n.memo].filter(Boolean).join('\n')).join('\n\n');
  try { await navigator.clipboard.writeText(text); $('copyNotes').textContent = '복사됨'; }
  catch { $('copyNotes').textContent = '복사 실패'; }
  setTimeout(() => { $('copyNotes').textContent = '전체 복사'; }, 1500);
};

// ---------- touch ----------
const filter = createTouchFilter();
const log = [];
function onPointer(e) {
  if (!pdf || !$('zoom').hidden) return;
  const type = { pointerdown: 'down', pointermove: 'move', pointerup: 'up', pointercancel: 'cancel' }[e.type];
  const o = stage.getBoundingClientRect(), X = e.clientX - o.left, Y = e.clientY - o.top;
  if (type === 'down') openNibs(false);
  const write = e.pointerType !== 'touch' && (pen || handOn && !menuOpen() && $('placing').hidden);
  if (write) onWrite(e, type, X, Y); else onDrag(e, type, X, Y);
  const zooming = handOn && !menuOpen() && $('placing').hidden && onPinch(e, type, X, Y);
  const r = filter.handle({ type, id: e.pointerId, kind: e.pointerType, x: X, y: Y,
    size: Math.max(e.width, e.height), t: e.timeStamp });
  if (write || zooming) return; // the filter only had to know that the pen is in use
  if (!r) return;
  if (r.swipe && !prefs.lock && $('placing').hidden) r.swipe === 'down' ? openMenu(panel) : closeMenu();
  const { W, H } = size();
  const placing = r.tap && !$('placing').hidden;
  const act = r.tap ? zone(r.x, r.y, W, H, r.kind) : null;
  log.unshift(`${r.kind === 'pen' ? '펜' : r.kind === 'touch' ? '손' : '마우스'} 크기 ${Math.round(r.size)} · ${Math.round(r.ms)}ms · ${
    placing ? '책갈피' : act ? { prev: '이전', next: '다음' }[act] : r.swipe ? '쓸기' : '무시: ' + (r.why || '아래 구석')}`);
  log.length = Math.min(log.length, 8);
  $('log').textContent = log.join('\n');
  if (placing) return void placeMark(r.x, r.y).catch(console.error);
  if (!act) return;
  if (!$('hint').hidden) { $('hint').hidden = true; prefs.taught = true; savePrefs(); return; }
  if (!$('popup').hidden) { $('popup').hidden = true; return; }
  if (panel === 'memo') return closeMenu(); // a stray tap while writing must not turn the page
  const note = !prefs.lock && !menuOpen() && noteAt(r.x, r.y);
  if (note) return openPopup(note);
  if (menuOpen()) closeMenu();
  turn(act === 'next' ? 1 : -1);
}
for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) stage.addEventListener(t, onPointer);
$('reader').addEventListener('contextmenu', e => { if (!['memoText', 'word'].includes(e.target.id)) e.preventDefault(); });

addEventListener('keydown', e => {
  if (!pdf || ['slider', 'memoText', 'word'].includes(e.target.id)) return;
  if (['ArrowRight', 'PageDown'].includes(e.key)) turn(1);
  if (['ArrowLeft', 'PageUp'].includes(e.key)) turn(-1);
  if (e.key === 'Escape' && $('zoom').hidden) menuOpen() ? closeMenu() : openMenu();
});

// ---------- menu ----------
function applyPrefs() {
  $('reader').dataset.theme = prefs.bg;
  filter.opts.penOnly = prefs.penOnly;
  filter.opts.maxSize = FINGER_SIZE[prefs.palm];
  $('penBadge').hidden = !prefs.penOnly;
  $('log').hidden = !prefs.log;
  $('lock').className = prefs.lock ? 'locked' : '';
  $('lock').setAttribute('aria-label', prefs.lock ? '잠금 풀기' : '잠그기');
  $('penOnly').setAttribute('aria-pressed', prefs.penOnly);
  $('penFree').setAttribute('aria-pressed', !prefs.penOnly);
  $('fullBtn').setAttribute('aria-pressed', !prefs.paper);
  $('paperBtn').setAttribute('aria-pressed', prefs.paper);
  if (book) drawBody();
  $('logBtn').setAttribute('aria-pressed', prefs.log);
  if (book) {
    $('spread').setAttribute('aria-pressed', book.spread);
    $('origBtn').setAttribute('aria-pressed', !book.text);
  }
  for (const [group, key] of [['themes', 'bg'], ['palm', 'palm']])
    for (const b of $(group).querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.v === prefs[key]);
  savePrefs();
}
for (const [group, key] of [['themes', 'bg'], ['palm', 'palm']])
  $(group).onclick = e => { if (e.target.dataset.v) { prefs[key] = e.target.dataset.v; applyPrefs(); } };
$('penOnly').onclick = () => { prefs.penOnly = true; applyPrefs(); };
$('penFree').onclick = () => { prefs.penOnly = false; applyPrefs(); };
const setPaper = on => { prefs.paper = on; book.step = 0; applyPrefs(); show(); };
$('fullBtn').onclick = () => setPaper(false);
$('paperBtn').onclick = () => setPaper(true);
$('logBtn').onclick = () => { prefs.log = !prefs.log; applyPrefs(); };
async function setText(on) {
  if (on) setWriting(false);
  if (on && !await textRun(book.page)) return toast('이 쪽에는 읽어올 글자가 없어요. 배율 조절을 써 주세요');
  book.text = on;
  book.step = 0;
  applyPrefs();
  await show();
}
$('origBtn').onclick = () => { if (book.text) setText(false); };
const setFont = d => {
  if (book.text) prefs.font = Math.min(44, Math.max(14, prefs.font + d));
  savePrefs();
  return book.text ? show() : setText(true); // the first press opens text view, the rest resize it
};
$('fontUp').onclick = () => setFont(2);
$('fontDown').onclick = () => setFont(-2);
$('spread').onclick = () => {
  book.spread = !book.spread;
  book.step = 0;
  applyPrefs();
  const { W, H } = size();
  if (W < H) toast('두 쪽 보기는 탭을 가로로 돌리면 보여요');
  show();
};
$('slider').oninput = () => { $('pageNo').textContent = `${$('slider').value} / ${book.pages}`; };
$('slider').onchange = () => { leave(+$('slider').value); book.page = +$('slider').value; book.step = 0; show(); };
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen()
  : document.documentElement.requestFullscreen().catch(() => toast('이 브라우저는 전체 화면을 지원하지 않아요'));

// A finger can always leave pen-only mode by holding the badge, in case the pen is missing.
let hold;
$('penBadge').onpointerdown = () => { hold = setTimeout(() => { prefs.penOnly = false; applyPrefs(); toast('손으로도 넘길 수 있어요'); }, 900); };
for (const t of ['pointerup', 'pointercancel', 'pointerleave']) $('penBadge').addEventListener(t, () => clearTimeout(hold));

// ---------- zoom: the only place where pinching and dragging do anything ----------
const fingers = new Map();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function setZoom(z, x = book.x) {
  book.z = clamp(z, 0.5, 4);
  book.x = clamp(x, -1, 1);
  views.forEach((v, i) => place(v, i, views.length));
}
$('zoomBtn').onclick = async () => {
  closeMenu();
  if (book.text) { book.text = false; applyPrefs(); }
  if (spreadOn()) { book.spread = false; applyPrefs(); toast('배율을 바꾸려고 한 쪽 보기로 바꿨어요'); }
  book.step = 0;
  await show();
  $('zoom').hidden = false;
};
$('zoom').addEventListener('pointerdown', e => { if (e.target === $('zoom')) fingers.set(e.pointerId, [e.clientX, e.clientY]); });
$('zoom').addEventListener('pointermove', e => {
  if (!fingers.has(e.pointerId)) return;
  const spreadOf = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  const before = fingers.size === 2 ? spreadOf() : 0;
  const dx = (e.clientX - fingers.get(e.pointerId)[0]) / fingers.size;
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  setZoom(before > 20 ? book.z * spreadOf() / before : book.z, book.x + dx / size().W);
});
for (const t of ['pointerup', 'pointercancel']) $('zoom').addEventListener(t, e => {
  if (fingers.delete(e.pointerId) && !fingers.size) show(); // redraw sharp
});
$('zIn').onclick = () => { setZoom(book.z * 1.08); show(); };
$('zOut').onclick = () => { setZoom(book.z / 1.08); show(); };
$('zFit').onclick = () => { setZoom(1, 0); show(); };
$('zWidth').onclick = () => { setZoom(size().W / views[0].L.w, 0); show(); };
$('zDone').onclick = () => { fingers.clear(); $('zoom').hidden = true; show(); };

let resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!pdf) return void ($('shelf').hidden || !editor.hidden || naming() || showShelf());
    if (panel !== 'memo' && panel !== 'find') { // the keyboard also resizes the screen
    book.step = 0; cache.clear(); show(0, hit); } }, 150);
});

// Reading is what this app is for: it opens on the page read last. The shelf is one tap away.
(async () => {
  const last = prefs.last && await db('readonly', books => books.getKey(prefs.last));
  if (last && !sessionStorage.getItem('pdf-reader-at')) await openBook(last);
  if (!pdf) await showShelf();
})().catch(e => { console.error(e); toast('책장을 열 수 없어요. 시크릿 모드라면 일반 창에서 열어 주세요.'); });

navigator.serviceWorker?.register('sw.js').catch(console.error); // offline use; only exists on HTTPS
