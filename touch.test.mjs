// Run: node touch.test.mjs
import assert from 'node:assert/strict';
import { createTouchFilter, zone, inkBox, bookCrop, pageCrop, paragraphs, spaces, flow, PAGE, glyphs, rawText, findIn, strokePath, nibRadii, nibPath, rubs, nearest, lineBoxes } from './touch.js';

const ev = (type, t, o = {}) => ({ type, t, id: 1, kind: 'touch', x: 700, y: 300, size: 25, ...o });
const tap = (f, t, o = {}, ms = 80) => { f.handle(ev('down', t, o)); return f.handle(ev('up', t + ms, o)); };

let f = createTouchFilter();
assert.equal(tap(f, 0).tap, true, 'finger tap');
assert.equal(tap(f, 1000, { size: 90 }).tap, false, 'wide contact');
assert.equal(tap(f, 2000, {}, 900).tap, false, 'resting contact');
f.handle(ev('down', 4000)); assert.equal(f.handle(ev('up', 4080, { x: 760 })).tap, false, 'drag');
f.handle(ev('down', 5000)); f.handle(ev('down', 5050, { id: 2, x: 100 }));
assert.equal(f.handle(ev('up', 5100)).tap, false, 'two at once');
assert.equal(f.handle(ev('up', 5100, { id: 2, x: 100 })).tap, false, 'two at once, second');
// thumb holding the tablet on the left must not block a tap on the right
f.handle(ev('down', 6000, { id: 9, x: 10 })); assert.equal(tap(f, 7000).tap, true, 'resting thumb');
f.handle(ev('cancel', 7500, { id: 9, x: 10 }));
// pen hover silences hands, then releases them
f.handle(ev('move', 9000, { id: 5, kind: 'pen' }));
assert.equal(tap(f, 9300).tap, false, 'hand right after pen');
assert.equal(tap(f, 10500).tap, true, 'hand later');
f.handle(ev('down', 11000)); f.handle(ev('move', 11020, { id: 5, kind: 'pen' }));
assert.equal(f.handle(ev('up', 11060)).tap, false, 'pen arrives during touch');
const stroke = (t, dx, dy, o = {}) => { f.handle(ev('down', t, o)); f.handle(ev('move', t + 40, { ...o, x: 700 + dx / 2, y: 300 + dy / 2 })); return f.handle(ev('up', t + 150, { ...o, x: 700 + dx, y: 300 + dy })); };
assert.equal(stroke(13000, 10, 120).swipe, 'down');
assert.equal(stroke(14000, 10, -120).swipe, 'up');
assert.equal(stroke(15000, 120, 60).swipe, '', 'sideways');
assert.equal(stroke(16000, 0, 120, { size: 90 }).swipe, '', 'palm slide');
f.opts.penOnly = true;
assert.equal(stroke(18000, 0, 120).swipe, 'down', 'menu still reachable in pen-only');
assert.equal(tap(f, 20000).tap, false, 'pen-only blocks fingers');
assert.equal(tap(f, 21000, { kind: 'pen' }).tap, true, 'pen-only allows pen');

assert.equal(zone(790, 300, 800, 1200, 'touch'), 'next');
assert.equal(zone(10, 300, 800, 1200, 'touch'), 'prev');
assert.equal(zone(410, 1150, 800, 1200, 'touch'), 'next');
assert.equal(zone(790, 1150, 800, 1200, 'touch'), null);
assert.equal(zone(790, 1150, 800, 1200, 'pen'), 'next');

const w = 100, h = 100, px = new Uint8ClampedArray(w * h * 4).fill(255);
assert.equal(inkBox(px, w, h), null, 'blank page');
for (let y = 20; y < 80; y++) for (let x = 10; x < 90; x++) px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
assert.deepEqual(inkBox(px, w, h), [0.1, 0.2, 0.9, 0.8]);
assert.deepEqual(bookCrop([null, [0, 0, 1, 1]]), [0, 0, 1, 1]);
const c = bookCrop([[.1, .1, .9, .9]]);
assert.ok(c[0] < .1 && c[0] > .08);
assert.equal(pageCrop(c, [.1, .1, .98, .9])[2] > .98, true, 'wide figure kept');
const ln = (str, y, x = 50, width = 300, size = 10) => ({ str, width, height: size, transform: [size, 0, 0, size, x, y] });
const text = items => paragraphs(items).map(p => p.text);
assert.deepEqual(text([ln('첫 문장이', 200), ln('이어진다.', 185, 50, 100), ln('새 문단', 170), ln('12', 20, 200, 10)]), ['첫 문장이 이어진다.', '새 문단']);
assert.deepEqual(text([ln('붙들어야 할 것 ', 200), ln('이 많아', 185), ln('진다', 170)]), ['붙들어야 할 것 이 많아진다']);
assert.deepEqual(text([ln('an exam-', 200), ln('ple here', 185)]), ['an example here']);
assert.deepEqual(paragraphs([]), []);
// both views must number characters the same way, even around a dropped page number and a removed hyphen
const its = [ln('7', 300, 200, 10), ln('an exam-', 200), ln('ple 책', 185)];
const g = glyphs(its, t => t.length);
const flat = paragraphs(its).flatMap(p => p.src.map((n, k) => [n, p.text[k]])).filter(([n]) => n >= 0);
for (const [n, c] of flat) assert.equal(g.raw[g.list[n].pos], c);
assert.equal(flat.length, 10);
assert.equal(rawText(its), g.raw);
const found = findIn('큰 의 지를 Will', '의지');
assert.deepEqual([found.length, found[0].start, found[0].end, found[0].before, found[0].hit, found[0].after], [1, 1, 3, '큰 ', '의 지', '를 Will']);
assert.equal(findIn('Will will', 'WILL').length, 2);
assert.deepEqual(findIn('아무 글', ' '), []);
assert.equal(strokePath([5, 6]), 'M5 6h.01');
assert.equal(strokePath([0, 0, 10, 0, 20, 10]), 'M0 0Q10 0 15 5L20 10');
assert.equal(rubs([0, 0, 100, 0], 50, 4, 5), true, 'between two far points');
assert.equal(rubs([0, 0, 100, 0], 50, 6, 5), false);
assert.ok(nibRadii([0, 0], [0.9], 10, true)[0] > nibRadii([0, 0], [0.1], 10, true)[0], 'pressing harder is thicker');
const tip = nibRadii([0, 0, 50, 0, 100, 0], [0.5, 0.5, 0.5], 10, true);
assert.ok(tip[0] < tip[1] && tip[2] < tip[1], 'pointed ends');
assert.equal(nibPath([5, 5], [2]), 'M3 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0z');
assert.ok(nibPath([0, 0, 10, 0], [1, 1]).endsWith('M0 1L10 1L10 -1L0 -1z'));
assert.equal(nibPath([0, 0, 10, 0, 0, 1], [1, 1, 1]).split('M').length, 5, 'both ends, the sharp turn, the outline');
assert.equal(rubs([3, 3], 4, 4, 5), true);
const cutUp = [ln('도덕은 자', 200), ln('신을 속인다', 185), ln('고 해도', 170)];
assert.deepEqual(paragraphs(cutUp, spaces(cutUp, '도덕은 자신을 속인다 고 해도')).map(p => p.text), ['도덕은 자신을 속인다 고 해도']);
assert.equal(spaces(cutUp, '다른 글'), null);
// three pages with a running title and page numbers become one text; the sentence goes on across the page
const pg = (n, ...body) => ({ page: n, paras: paragraphs([ln('책 제목', 400, 50, 60), ...body, ln(`${n} / 90`, 20, 200, 30)]) });
const run = flow([pg(4, ln('첫 문장이', 200)), pg(5, ln('이어진다.', 200, 50, 100), ln('새 문단이다.', 170)), pg(6, ln('다음 쪽.', 200))]);
assert.deepEqual(run.map(p => p.text), ['첫 문장이 이어진다.', '새 문단이다.', '다음 쪽.']);
assert.equal(run[0].src[0], 4 * PAGE + 3, 'numbers count the title that was left out');
assert.ok(run.every(p => p.src.length === p.text.length));
assert.equal(flow([pg(4, ln('하나', 200))]).length, 3, 'a single page keeps everything');
const bx = [{ l: 0, t: 0, r: 10, b: 10 }, { l: 12, t: 0, r: 20, b: 10 }, { l: 0, t: 20, r: 10, b: 30 }];
assert.equal(nearest(bx, 18, 13).box, bx[1]);
assert.equal(nearest([], 1, 1), null);
assert.deepEqual(lineBoxes(bx), [{ l: 0, t: 0, r: 20, b: 10 }, bx[2]]);
console.log('ok');
