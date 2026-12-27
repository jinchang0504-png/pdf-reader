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
        if (opts.penOnly) reject(c, '펜 전용');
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
    return { tap: !c.why, why: c.why, kind: c.kind, x: c.x, y: c.y, size: c.size, ms };
  }
  return { handle, opts };
}

// Side strips turn pages, the middle opens the menu. Bottom corners are dead for fingers: palms land there.
export function zone(x, y, w, h, kind) {
  const side = x < w * 0.3 ? 'prev' : x > w * 0.7 ? 'next' : 'menu';
  if (kind === 'touch' && side !== 'menu' && y > h * 0.8) return null;
  return side;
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

// Turns PDF.js text items into paragraphs [{text, scale}] so the text can be laid out again at any size.
// ponytail: position heuristics; tables and two-column pages may read oddly, and the original view is one tap away.
export function paragraphs(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (it.str === undefined) continue;
    const x = it.transform[4], y = it.transform[5];
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height;
    if (it.str.trim()) {
      if (!cur || Math.abs(y - cur.y) > cur.size * 0.6) lines.push(cur = { text: '', x, y, size, right: x });
      else if (x - cur.right > size * 0.2 && !cur.text.endsWith(' ')) cur.text += ' ';
      cur.text += it.str;
      cur.size = Math.max(cur.size, size);
      cur.right = x + it.width;
    } else if (cur && it.str) cur.text += ' ';
  }
  // A lone number at the very top or bottom is the page number.
  const ys = lines.map(l => l.y), top = Math.max(...ys), bottom = Math.min(...ys);
  const body = lines.filter(l => !((l.y === top || l.y === bottom) && /^\W*\d{1,4}\W*$/.test(l.text)));
  if (!body.length) return [];

  const mid = a => a.sort((p, q) => p - q)[a.length >> 1];
  const size = mid(body.map(l => l.size));
  const left = mid(body.map(l => l.x)), right = Math.max(...body.map(l => l.right));
  const gap = mid(body.slice(1).map((l, i) => body[i].y - l.y).filter(g => g > 0)) || size * 1.5;
  const keepsSpaces = body.some(l => /\s$/.test(l.text)); // then a line without one was broken mid-word

  const out = [];
  body.forEach((l, i) => {
    const prev = body[i - 1], p = out.at(-1);
    const fresh = !prev || prev.y - l.y > gap * 1.35 || l.y > prev.y || Math.abs(l.size - prev.size) > size * 0.15
      || l.x - left > size * 0.8 && l.x - prev.x > size * 0.5 || prev.right < left + (right - left) * 0.8;
    const text = l.text.replace(/\s+/g, ' ');
    if (fresh) return out.push({ text: text.trimStart(), scale: Math.min(1.6, Math.max(0.8, l.size / size)) });
    if (/[a-z]-\s*$/.test(p.text) && /^[a-z]/.test(text)) p.text = p.text.replace(/-\s*$/, '') + text;
    else if (/\s$/.test(p.text)) p.text += text.trimStart();
    else if (/[\u3040-\u30ff\u4e00-\u9fff、。]$/.test(p.text) && /^[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) p.text += text;
    else p.text += (keepsSpaces && /[가-힣]$/.test(p.text) && /^[가-힣]/.test(text) ? '' : ' ') + text;
  });
  return out.map(p => ({ ...p, text: p.text.trim() })).filter(p => p.text);
}
