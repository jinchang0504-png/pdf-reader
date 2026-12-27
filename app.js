import * as pdfjs from './vendor/pdf.min.mjs';
import { createTouchFilter, FINGER_SIZE, zone, inkBox, bookCrop, pageCrop, paragraphs } from './touch.js';

const $ = id => document.getElementById(id);
const url = p => new URL(p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = url('vendor/pdf.worker.min.mjs');

const prefs = { bg: 'white', font: 22, palm: 'normal', penOnly: false, log: false, hinted: false,
  ...JSON.parse(localStorage.getItem('pdf-reader-prefs') || '{}') };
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
      cover: (await drawCanvas(pdf, 1, 360)).toDataURL('image/jpeg', 0.8),
    };
    await db('readwrite', (books, files) => { files.put(file, book.id); books.put(book); });
  } finally { task.destroy(); }
}

// ---------- shelf ----------
async function showShelf() {
  const list = (await db('readonly', books => books.getAll())).sort((a, b) => b.opened - a.opened);
  $('empty').hidden = list.length > 0;
  $('books').replaceChildren(...list.map(b => {
    const el = document.createElement('article');
    el.className = 'book';
    el.innerHTML = '<button class="open"><img class="cover" alt=""><span class="name"></span></button><div class="row"><span></span><button>삭제</button></div>';
    el.querySelector('img').src = b.cover;
    el.querySelector('.name').textContent = b.name;
    el.querySelector('.row span').textContent = `${b.page} / ${b.pages}`;
    el.querySelector('.open').onclick = () => openBook(b.id);
    el.querySelector('.row button').onclick = async () => {
      if (!confirm(`"${b.name}"을(를) 책장에서 지울까요? 읽던 위치도 사라져요. 원본 파일은 그대로 남아요.`)) return;
      await db('readwrite', (books, files) => { books.delete(b.id); files.delete(b.id); });
      showShelf();
    };
    return el;
  }));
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
let book, task, pdf, boxes, cache, seq = 0;
const stage = $('stage');
const size = () => ({ W: stage.clientWidth, H: stage.clientHeight });
const wide = () => { const { W, H } = size(); return W > H && book.spread; };
const spreadOn = () => wide() && !book.text; // text view flows one PDF page into columns instead
// In a spread the cover stands alone, then 2-3, 4-5, and so on.
const shown = p => !spreadOn() || p === 1 ? [p] : [p - p % 2, p - p % 2 + 1].filter(n => n <= book.pages);

async function openBook(id) {
  let next;
  try {
    const [b, blob] = await Promise.all([db('readonly', s => s.get(id)), db('readonly', (_, f) => f.get(id))]);
    next = await openPdf(blob);
    pdf = await next.promise;
    book = b;
  } catch (e) { console.error(e); next?.destroy(); return toast('책을 열 수 없어요'); }
  task = next;
  boxes = new Map();
  cache = new Map();
  book.opened = Date.now();
  $('title').textContent = book.name;
  $('slider').max = book.pages;
  $('shelf').hidden = true;
  $('reader').hidden = false;
  $('hint').hidden = prefs.hinted;
  history.pushState({ reading: true }, ''); // Android's back gesture returns to the shelf
  applyPrefs();
  await show();
}

function closeBook() {
  if (!task) return;
  seq++;
  task.destroy();
  task = pdf = null;
  moving = null;
  views = [];
  stage.replaceChildren();
  $('menu').hidden = $('zoom').hidden = true;
  $('reader').hidden = true;
  $('shelf').hidden = false;
  if (document.fullscreenElement) document.exitFullscreen();
  showShelf();
}
addEventListener('popstate', closeBook);
$('back').onclick = () => history.back();

// Size of a page at zoom 1, where the cropped page just fits its box.
async function layout(n) {
  const page = await pdf.getPage(n);
  if (!boxes.has(n)) boxes.set(n, await measure(pdf, n));
  const crop = pageCrop(book.crop, boxes.get(n));
  const { W, H } = size();
  const boxW = spreadOn() ? W / 2 : W;
  const v = page.getViewport({ scale: 1 });
  const cw = v.width * (crop[2] - crop[0]), ch = v.height * (crop[3] - crop[1]);
  const fit = Math.min(boxW / cw, H / ch);
  return { page, crop, fit, w: cw * fit, h: ch * fit, boxW, H };
}
const zoomNow = () => spreadOn() || book.text ? 1 : book.z;
const OVERLAP = 60; // px repeated between two screens of a zoomed page
const steps = L => Math.max(1, Math.ceil((L.h * zoomNow() - L.H - 2) / (L.H - OVERLAP)) + 1);

function render(n) {
  const { W, H } = size();
  const key = [n, W, H, zoomNow(), spreadOn()].join();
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
      await L.page.render({ canvas, viewport }).promise;
      return { canvas, L };
    })();
    job.catch(() => cache.delete(key));
    cache.set(key, job);
    if (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

function place({ canvas, L }, i, count) {
  const z = zoomNow(), w = L.w * z, h = L.h * z;
  const { W } = size();
  const left = count === 2 ? i * L.boxW + (L.boxW - w) / 2 : (W - w) / 2 + (spreadOn() || book.text ? 0 : book.x * W);
  const top = h <= L.H + 2 ? (L.H - h) / 2 : -Math.min(book.step * (L.H - OVERLAP), h - L.H);
  Object.assign(canvas.style, { width: w + 'px', height: h + 'px', left: left + 'px', top: top + 'px' });
}

// Text view: the page's words laid out again at the chosen size. Pages with hardly any text stay as pictures.
async function textView(n) {
  const page = await pdf.getPage(n);
  const paras = paragraphs((await page.getTextContent()).items);
  if (paras.reduce((sum, p) => sum + p.text.length, 0) < 20) return null;
  const el = document.createElement('div');
  el.className = 'text';
  const { W, H } = size();
  const pad = Math.round(Math.min(W, H) * 0.07);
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

let views = [], stepCount = 1, moving = null;
function settle() { // end a running page turn at once
  if (!moving) return;
  const { anim, old } = moving;
  moving = null;
  anim.cancel();
  old.remove();
}

// dir: 1 or -1 animates a page turn, 0 just redraws.
async function show(dir = 0) {
  const my = ++seq;
  try {
    const pages = shown(book.page);
    const text = book.text && await textView(book.page);
    const next = text ? [text] : await Promise.all(pages.map(render));
    if (my !== seq || !pdf) return;
    settle();
    const old = stage.lastElementChild;
    const samePage = !text && next[0].canvas === views[0]?.canvas && next.length === views.length;
    views = next;
    if (samePage) {
      stepCount = steps(next[0].L);
      book.step = Math.min(book.step, stepCount - 1);
      for (const v of views) v.canvas.style.transition = dir ? 'top .22s ease-out' : '';
      views.forEach((v, i) => place(v, i, pages.length));
    } else {
      const layer = document.createElement('div');
      layer.className = 'layer';
      layer.append(...views.map(v => v.canvas || v.el));
      if (dir > 0) stage.prepend(layer); else stage.append(layer);
      if (text) {
        const { W } = size();
        stepCount = Math.max(1, Math.ceil((text.el.scrollWidth + 2 * text.pad - 2) / W));
        book.step = Math.min(book.step, stepCount - 1);
        text.el.style.transform = `translateX(${-book.step * W}px)`;
      } else {
        stepCount = spreadOn() ? 1 : steps(next[0].L);
        book.step = Math.min(book.step, stepCount - 1);
        for (const v of views) v.canvas.style.transition = '';
        views.forEach((v, i) => place(v, i, pages.length));
      }
      if (dir && old && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // The upper sheet moves: off to the left going forward, back in from the left going back.
        const frames = [{ transform: 'none' }, { transform: 'translateX(-102%)' }];
        const anim = (dir > 0 ? old : layer).animate(dir > 0 ? frames : frames.reverse(), { duration: 260, easing: 'ease-out', fill: 'both' });
        const m = moving = { anim, old };
        anim.onfinish = () => { if (moving === m) settle(); };
      } else old?.remove();
    }
    $('slider').value = book.page;
    $('pageNo').textContent = `${pages.join('-')} / ${book.pages}`;
    saveBook(book).catch(e => { console.error(e); toast('읽던 위치를 저장하지 못했어요'); });
    // Draw the neighbours now, so a turn is instant.
    const last = pages.at(-1);
    if (!book.text) for (const n of [last + 1, spreadOn() && last + 2, pages[0] - 1]) if (n && n <= book.pages) render(n).catch(() => {});
  } catch (e) {
    if (my === seq) { console.error(e); toast('이 페이지를 그릴 수 없어요'); }
  }
}

let queue = Promise.resolve(); // quick taps run in order
const turn = dir => { queue = queue.then(() => doTurn(dir)).catch(console.error); };
async function doTurn(dir) {
  if (!pdf) return;
  const pages = shown(book.page);
  if (dir > 0) {
    if (book.step < stepCount - 1) book.step++;
    else if (pages.at(-1) < book.pages) { book.page = pages.at(-1) + 1; book.step = 0; }
    else return toast('마지막 페이지예요');
  } else if (book.step > 0) book.step--;
  else if (pages[0] > 1) { book.page = pages[0] - 1; book.step = 1e9; } // show() stops at the last screen
  else return;
  await show(dir);
}

// ---------- touch ----------
const filter = createTouchFilter();
const log = [];
function onPointer(e) {
  if (!pdf || !$('zoom').hidden) return;
  const type = { pointerdown: 'down', pointermove: 'move', pointerup: 'up', pointercancel: 'cancel' }[e.type];
  const r = filter.handle({ type, id: e.pointerId, kind: e.pointerType, x: e.clientX, y: e.clientY,
    size: Math.max(e.width, e.height), t: e.timeStamp });
  if (!r) return;
  const { W, H } = size();
  const act = r.tap ? zone(r.x, r.y, W, H, r.kind) : null;
  log.unshift(`${r.kind === 'pen' ? '펜' : r.kind === 'touch' ? '손' : '마우스'} 크기 ${Math.round(r.size)} · ${Math.round(r.ms)}ms · ${
    act ? { prev: '이전', next: '다음', menu: '메뉴' }[act] : '무시: ' + (r.why || '아래 구석')}`);
  log.length = Math.min(log.length, 8);
  $('log').textContent = log.join('\n');
  if (!act) return;
  if (!$('hint').hidden) { $('hint').hidden = true; prefs.hinted = true; savePrefs(); return; }
  if (!$('menu').hidden) { $('menu').hidden = true; return; }
  if (act === 'menu') $('menu').hidden = false;
  else turn(act === 'next' ? 1 : -1);
}
for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) stage.addEventListener(t, onPointer);
$('reader').addEventListener('contextmenu', e => e.preventDefault());

addEventListener('keydown', e => {
  if (!pdf || e.target.id === 'slider') return;
  if (['ArrowRight', 'PageDown'].includes(e.key)) turn(1);
  if (['ArrowLeft', 'PageUp'].includes(e.key)) turn(-1);
  if (e.key === 'Escape') $('menu').hidden = !$('menu').hidden;
});

// ---------- menu ----------
function applyPrefs() {
  $('reader').dataset.theme = prefs.bg;
  filter.opts.penOnly = prefs.penOnly;
  filter.opts.maxSize = FINGER_SIZE[prefs.palm];
  $('penBadge').hidden = !prefs.penOnly;
  $('log').hidden = !prefs.log;
  $('penOnly').setAttribute('aria-pressed', prefs.penOnly);
  $('logBtn').setAttribute('aria-pressed', prefs.log);
  if (book) {
    $('spread').setAttribute('aria-pressed', book.spread);
    $('textBtn').setAttribute('aria-pressed', !!book.text);
  }
  for (const [group, key] of [['themes', 'bg'], ['palm', 'palm']])
    for (const b of $(group).querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.v === prefs[key]);
  savePrefs();
}
for (const [group, key] of [['themes', 'bg'], ['palm', 'palm']])
  $(group).onclick = e => { if (e.target.dataset.v) { prefs[key] = e.target.dataset.v; applyPrefs(); } };
$('penOnly').onclick = () => {
  prefs.penOnly = !prefs.penOnly;
  applyPrefs();
  $('menu').hidden = true; // a finger could not close it once pen-only is on
  toast(prefs.penOnly ? '이제 펜으로만 넘어가요' : '손으로도 넘길 수 있어요');
};
$('logBtn').onclick = () => { prefs.log = !prefs.log; applyPrefs(); };
async function setText(on) {
  if (on && !await textView(book.page)) return toast('이 쪽에는 읽어올 글자가 없어요. 배율 조절을 써 주세요');
  book.text = on;
  book.step = 0;
  applyPrefs();
  await show();
}
$('textBtn').onclick = () => setText(!book.text);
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
$('slider').onchange = () => { book.page = +$('slider').value; book.step = 0; show(); };
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen()
  : $('reader').requestFullscreen().catch(() => toast('이 브라우저는 전체 화면을 지원하지 않아요'));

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
  $('menu').hidden = true;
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
  resizeTimer = setTimeout(() => { if (pdf) { book.step = 0; cache.clear(); show(); } }, 150);
});

showShelf().catch(e => { console.error(e); toast('책장을 열 수 없어요. 시크릿 모드라면 일반 창에서 열어 주세요.'); });

navigator.serviceWorker?.register('sw.js').catch(console.error); // offline use; only exists on HTTPS
