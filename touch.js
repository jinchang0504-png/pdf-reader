// Pure decision logic: which contacts count as a tap, and what is ink on a page.
// No DOM here, so touch.test.mjs can run it in Node.

export const LIMITS = {
  penGuard: 800,   // ms after any pen activity during which hands are ignored
  longTouch: 350,  // ms; a resting palm stays longer than a tap
  move: 12,        // CSS px of allowed wobble
  together: 200,   // ms; contacts landing this close together are a palm
  near: 220,       // CSS px; a contact this close to another active one is part of the same hand
};
// Largest contact (CSS px) still read as a fingertip. Hardware reports differ, so the user can change it.
export const FINGER_SIZE = { strong: 35, normal: 50, weak: 80 };

export function createTouchFilter() {
  const live = new Map();
  let lastPen = -Infinity;
  const opts = { penOnly: false, maxSize: FINGER_SIZE.normal };
  const reject = (c, why) => { c.why ||= why; };

  // e: {type:'down'|'move'|'up'|'cancel', id, kind:'pen'|'touch'|'mouse', x, y, size, t}
  // Returns null while undecided, or {tap:boolean, why, kind, x, y, size, ms} when the contact ends.
  function handle(e) {
    if (e.kind === 'pen') {
      lastPen = e.t;
      for (const c of live.values()) if (c.kind === 'touch') reject(c, '펜 사용 중');
    }
    if (e.type === 'down') {
      const c = { kind: e.kind, x: e.x, y: e.y, t: e.t, size: e.size, why: '' };
      if (e.kind === 'touch') {
        if (e.t - lastPen < LIMITS.penGuard) reject(c, '펜 사용 중');
        for (const o of live.values()) {
          if (o.kind !== 'touch') continue;
          if (e.t - o.t < LIMITS.together || Math.hypot(e.x - o.x, e.y - o.y) < LIMITS.near) {
            reject(o, '여러 곳 닿음');
            reject(c, '여러 곳 닿음');
          }
        }
      }
      live.set(e.id, c);
    }
    const c = live.get(e.id);
    if (!c) return null;
    c.size = Math.max(c.size, e.size || 0);
    if (c.kind === 'touch' && c.size > opts.maxSize) reject(c, '넓게 닿음');
    if (Math.hypot(e.x - c.x, e.y - c.y) > LIMITS.move) reject(c, '움직임');
    if (e.type !== 'up' && e.type !== 'cancel') return null;
    live.delete(e.id);
    const ms = e.t - c.t;
    if (e.type === 'cancel') reject(c, '시스템이 취소');
    if (ms > (c.kind === 'touch' ? LIMITS.longTouch : 700)) reject(c, '오래 닿음');
    // A quick upright stroke of one fingertip; the caller decides whether it means anything.
    const dx = e.x - c.x, dy = e.y - c.y;
    const swipe = c.kind === 'touch' && c.why === '움직임' && c.size <= opts.maxSize && ms < 800
      && Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5 ? (dy > 0 ? 'down' : 'up') : '';
    if (opts.penOnly && c.kind === 'touch') reject(c, '펜 전용');
    return { tap: !c.why, swipe, why: c.why, kind: c.kind, x: c.x, y: c.y, size: c.size, ms };
  }
  return { handle, opts };
}

// The left half goes back, the right half goes on. Bottom corners are dead for fingers: palms land there.
export function zone(x, y, w, h, kind) {
  if (kind === 'touch' && y > h * 0.8 && (x < w * 0.3 || x > w * 0.7)) return null;
  return x < w / 2 ? 'prev' : 'next';
}

// Bounding box of everything that differs from the paper colour, as fractions [left, top, right, bottom].
export function inkBox(px, w, h) {
  const lum = i => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.6 + px[i * 4 + 2] * 0.1;
  const at = (x, y) => lum(y * w + x);
  const paper = [at(2, 2), at(w - 3, 2), at(2, h - 3), at(w - 3, h - 3)].sort((a, b) => a - b)[2];
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (Math.abs(at(x, y) - paper) > 28) { rows[y]++; cols[x]++; }
  }
  const ink = n => n >= 2; // one stray pixel is scan dust
  const l = cols.findIndex(ink), t = rows.findIndex(ink);
  if (l < 0 || t < 0) return null;
  return [l / w, t / h, (cols.findLastIndex(ink) + 1) / w, (rows.findLastIndex(ink) + 1) / h];
}

// One crop for the whole book, so text size never jumps between pages.
// Ignores full-bleed pages and, with enough samples, the single most extreme page on each side.
export function bookCrop(boxes) {
  const ok = boxes.filter(b => b && !(b[2] - b[0] > 0.95 && b[3] - b[1] > 0.95));
  if (!ok.length) return [0, 0, 1, 1];
  const k = ok.length >= 5 ? 1 : 0;
  const lo = i => ok.map(b => b[i]).sort((a, b) => a - b)[k];
  const hi = i => ok.map(b => b[i]).sort((a, b) => b - a)[k];
  return pad([lo(0), lo(1), hi(2), hi(3)]);
}

// The book crop, grown when this page has ink outside it. Content is never cut off.
export function pageCrop(book, box) {
  if (!box) return book;
  const p = pad(box);
  return [Math.min(book[0], p[0]), Math.min(book[1], p[1]), Math.max(book[2], p[2]), Math.max(book[3], p[3])];
}

function pad([l, t, r, b], m = 0.015) {
  return [Math.max(0, l - m), Math.max(0, t - m), Math.min(1, r + m), Math.min(1, b + m)];
}

// Every visible (non-space) character of a page has a number: its place in the PDF's own text order.
// Highlights and the bookmark are stored with these numbers, so they show in both the original and the text view.

// Turns PDF.js text items into paragraphs [{text, scale, src}] so the text can be laid out again at any size.
// src[k] is the number of character k, or -1 for a space.
// ponytail: position heuristics; tables and two-column pages may read oddly, and the original view is one tap away.
// spaced: numbers of the characters followed by a space, when known (see spaces).
export function paragraphs(items, spaced = null) {
  const lines = [];
  let cur = null, count = 0;
  const str = chars => chars.map(c => c[0]).join('');
  const space = [' ', -1];
  for (const it of items) {
    if (it.str === undefined) continue;
    const x = it.transform[4], y = it.transform[5];
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height;
    const chars = it.str.split('').map(c => /\s/.test(c) ? space : [c, count++]);
    if (it.str.trim()) {
      if (!cur || Math.abs(y - cur.y) > cur.size * 0.6) lines.push(cur = { chars: [], x, y, size, right: x });
      else if (x - cur.right > size * 0.2) cur.chars.push(space);
      cur.chars.push(...chars);
      cur.size = Math.max(cur.size, size);
      cur.right = x + it.width;
    } else if (cur && it.str) cur.chars.push(space);
  }
  if (spaced) for (const l of lines) if (spaced.has(l.chars.at(-1)[1])) l.chars.push(space);
  // A lone number at the very top or bottom is the page number.
  const ys = lines.map(l => l.y), top = Math.max(...ys), bottom = Math.min(...ys);
  const body = lines.filter(l => !((l.y === top || l.y === bottom) && /^\W*\d{1,4}\W*$/.test(str(l.chars))));
  if (!body.length) return [];

  const mid = a => a.sort((p, q) => p - q)[a.length >> 1];
  const size = mid(body.map(l => l.size));
  const left = mid(body.map(l => l.x)), right = Math.max(...body.map(l => l.right));
  const gap = mid(body.slice(1).map((l, i) => body[i].y - l.y).filter(g => g > 0)) || size * 1.5;
  const keepsSpaces = !!spaced || body.some(l => l.chars.at(-1)[1] < 0); // then a line without one was broken mid-word

  const out = [];
  body.forEach((l, i) => {
    const prev = body[i - 1], p = out.at(-1);
    const fresh = !prev || prev.y - l.y > gap * 1.35 || l.y > prev.y || Math.abs(l.size - prev.size) > size * 0.15
      || l.x - left > size * 0.8 && l.x - prev.x > size * 0.5 || prev.right < left + (right - left) * 0.8;
    if (fresh) return out.push({ chars: [...l.chars], scale: Math.min(1.6, Math.max(0.8, l.size / size)), indent: l.x - left > size * 0.8, last: l });
    p.last = l;
    const before = str(p.chars), text = str(l.chars);
    if (/[a-z]-\s*$/.test(before) && /^[a-z]/.test(text)) p.chars.length = before.lastIndexOf('-');
    else if (/[\u3040-\u30ff\u4e00-\u9fff、。]$/.test(before) && /^[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) ;
    else if (!(keepsSpaces && /[가-힣]$/.test(before) && /^[가-힣]/.test(text))) p.chars.push(space);
    p.chars.push(...l.chars);
  });
  return out.map(({ chars, scale, indent, last }) => {
    const tidy = chars.filter((c, i) => c[1] >= 0 || i && chars[i - 1][1] >= 0); // single spaces, none in front
    if (tidy.at(-1)?.[1] < 0) tidy.pop();
    return { text: str(tidy), src: tidy.map(c => c[1]), scale, indent,
      full: last.right >= left + (right - left) * 0.8, solid: keepsSpaces && last.chars.at(-1)[1] >= 0 }; // how the last line ends
  }).filter(p => p.text);
}

// PDF.js drops the spaces at line ends, so a broken Korean word looks like two words. drawn is every character
// the page draws, spaces included. Returns the numbers of the characters followed by a space, or null if it does not match.
export function spaces(items, drawn) {
  const words = items.map(it => it.str || '').join('').replace(/\s+/g, ''), out = new Set();
  let n = 0;
  for (const c of drawn) if (/\s/.test(c)) out.add(n - 1); else if (c !== words[n++]) return null;
  return n === words.length ? out : null;
}

// Joins the paragraphs of several pages into one text without gaps. In the result a character's number is
// page * PAGE + its number on that page. Titles and page numbers repeated at the edge of pages are left out.
export const PAGE = 1e5;
export function flow(pages) { // [{page, paras}]
  const bare = p => p.text.replace(/[\d\s\0]+/g, ''), seen = new Map();
  const edges = paras => paras.length > 1 ? [paras[0], paras.at(-1)] : [];
  for (const { paras } of pages) for (const p of edges(paras)) seen.set(bare(p), (seen.get(bare(p)) || 0) + 1);
  const often = Math.min(3, pages.length);
  const out = [];
  for (const { page, paras } of pages) {
    const cut = pages.length < 2 ? [] : edges(paras).filter(p => p.text.length < 80 && seen.get(bare(p)) >= often);
    paras.filter(p => !cut.includes(p)).forEach((p, k) => {
      const src = p.src.map(i => i < 0 ? -1 : page * PAGE + i), a = out.at(-1);
      const goesOn = !k && a && a.full && !p.indent && a.scale === p.scale && !/[.!?:。」』”"’')\]]$/.test(a.text);
      if (!goesOn) return out.push({ ...p, src });
      if (/[a-z]-$/.test(a.text) && /^[a-z]/.test(p.text)) { a.text = a.text.slice(0, -1); a.src.pop(); }
      else if (!(/[\u3040-\u30ff\u4e00-\u9fff、]$/.test(a.text) && /^[\u3040-\u30ff\u4e00-\u9fff]/.test(p.text))
        && !(a.solid && /[가-힣]$/.test(a.text) && /^[가-힣]/.test(p.text))) { a.text += ' '; a.src.push(-1); }
      a.text += p.text;
      a.src.push(...src);
      a.full = p.full;
      a.solid = p.solid;
    });
  }
  return out;
}

// Box of each numbered character in PDF units, plus the raw text for quotes. measure(str) gives a relative width.
export function glyphs(items, measure) {
  const list = [];
  let raw = '';
  for (const it of items) {
    if (it.str === undefined) continue;
    const x = it.transform[4], y = it.transform[5];
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height;
    const per = it.width / (measure(it.str) || 1);
    let at = 0;
    for (const c of it.str) {
      const w = measure(c) * per;
      for (let k = 0; k < c.length; k++) { // both halves of an emoji share its box
        if (!/\s/.test(c)) list.push({ pos: raw.length, x0: x + at, x1: x + at + w, y0: y - size * 0.22, y1: y + size * 0.9 });
        raw += c[k];
      }
      at += w;
    }
    if (it.hasEOL) raw += ' ';
  }
  return { raw, list };
}

// The same text as glyphs().raw, without measuring anything.
export const rawText = items => items.map(it => it.str === undefined ? '' : it.str + (it.hasEOL ? ' ' : '')).join('');

// Every place a word occurs. Spaces are ignored, because Korean lines break inside words and PDFs lose spaces.
// start and end number characters the way glyphs().list does.
export function findIn(raw, word) {
  const low = c => { const l = c.toLowerCase(); return l.length === 1 ? l : c; }; // keeps one unit per character
  const squeeze = s => { let text = ''; const pos = []; for (let k = 0; k < s.length; k++) if (!/\s/.test(s[k])) { text += low(s[k]); pos.push(k); } return { text, pos }; };
  const { text, pos } = squeeze(raw), w = squeeze(word.normalize('NFC')).text, out = [];
  if (!w) return out;
  for (let at = text.indexOf(w); at >= 0; at = text.indexOf(w, at + w.length)) {
    const a = pos[at], b = pos[at + w.length - 1] + 1, tidy = s => s.replace(/\s+/g, ' ');
    out.push({ start: at, end: at + w.length, hit: tidy(raw.slice(a, b)),
      before: (a > 22 ? '…' : '') + tidy(raw.slice(Math.max(0, a - 22), a)), after: tidy(raw.slice(b, b + 60)) + (b + 60 < raw.length ? '…' : '') });
  }
  return out;
}

// Handwriting: a stroke is a flat list [x, y, x, y, ...]. Drawn as curves through the midpoints, so it looks smooth.
export function strokePath(p) {
  let d = `M${p[0]} ${p[1]}`;
  if (p.length === 2) return d + 'h.01'; // a dot: the round line end draws it
  for (let k = 2; k < p.length - 2; k += 2) d += `Q${p[k]} ${p[k + 1]} ${(p[k] + p[k + 2]) / 2} ${(p[k + 1] + p[k + 3]) / 2}`;
  return d + `L${p.at(-2)} ${p.at(-1)}`;
}
// Pens whose line follows the pressure: the half width at every point. force: 0 to 1 for each point.
export function nibRadii(p, force, w, brush) {
  const [least, gain] = brush ? [0.1, 2.2] : [0.45, 1.2];
  let f = force[0];
  const r = force.map(q => w / 2 * (least + gain * (f = f * 0.6 + q * 0.4))); // evened out, sensors jump
  if (brush && r.length > 1) for (const step of [1, -1]) { // pointed ends
    for (let i = step > 0 ? 0 : r.length - 1, far = 0; r[i] !== undefined && far < w * 2; i += step) {
      r[i] *= 0.2 + 0.8 * far / (w * 2);
      if (r[i + step] !== undefined) far += Math.hypot(p[2 * (i + step)] - p[2 * i], p[2 * (i + step) + 1] - p[2 * i + 1]);
    }
  }
  return r;
}
// Outline of a stroke with a half width of its own at every point, to be filled.
export function nibPath(p, r) {
  const n = r.length, f = v => +v.toFixed(1), left = [], right = [];
  const round = i => `M${f(p[2 * i] - r[i])} ${f(p[2 * i + 1])}a${f(r[i])} ${f(r[i])} 0 1 0 ${f(2 * r[i])} 0a${f(r[i])} ${f(r[i])} 0 1 0 ${f(-2 * r[i])} 0z`;
  if (n === 1) return round(0);
  let d = round(0) + round(n - 1);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), x = p[2 * i], y = p[2 * i + 1];
    const dx = p[2 * b] - p[2 * a], dy = p[2 * b + 1] - p[2 * a + 1], len = Math.hypot(dx, dy) || 1;
    left.push(f(x - dy / len * r[i]), f(y + dx / len * r[i]));
    right.unshift(f(x + dy / len * r[i]), f(y - dx / len * r[i]));
    if ((x - p[2 * a]) * (p[2 * b] - x) + (y - p[2 * a + 1]) * (p[2 * b + 1] - y) < 0) d += round(i); // fills the corner of a sharp turn
  }
  return d + strokePath(left) + strokePath(right).replace('M', 'L') + 'z';
}
// Does the eraser at x, y with radius r touch the stroke?
export function rubs(p, x, y, r) {
  if (p.length === 2) return Math.hypot(p[0] - x, p[1] - y) < r;
  for (let k = 0; k < p.length - 2; k += 2) {
    const dx = p[k + 2] - p[k], dy = p[k + 3] - p[k + 1];
    const t = Math.min(1, Math.max(0, ((x - p[k]) * dx + (y - p[k + 1]) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(p[k] + t * dx - x, p[k + 1] + t * dy - y) < r) return true;
  }
  return false;
}

// The character closest to a point. Being on the right line matters more than being near sideways.
export function nearest(boxes, x, y) {
  let best = null, cost = Infinity;
  for (const b of boxes) {
    const dx = Math.max(b.l - x, 0, x - b.r), dy = Math.max(b.t - y, 0, y - b.b);
    if (dx + dy * 4 < cost) { cost = dx + dy * 4; best = b; }
  }
  return best && { box: best, cost };
}

// Joins neighbouring character boxes into one box per line.
export function lineBoxes(boxes) {
  const out = [];
  for (const { l, t, r, b } of boxes) {
    const p = out.at(-1);
    if (p && Math.abs((t + b) - (p.t + p.b)) < (b - t) && l > p.l - 1) {
      p.r = Math.max(p.r, r); p.t = Math.min(p.t, t); p.b = Math.max(p.b, b);
    } else out.push({ l, t, r, b });
  }
  return out;
}
