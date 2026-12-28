// Draws the bookcase as real 3D: photographed wood, leather and linen (Poly Haven, CC0), one still image per shelf.
// Soft light comes from adding up many renders, each lit from a slightly different direction. While books move, a few
// renders per frame are enough; once they rest, the full picture is built up and nothing runs any more.
// Units are centimetres.
import * as THREE from './vendor/three.min.js';

let PX = 12;                   // CSS pixels per centimetre, adjusted so whole shelves fill the screen
export const ROW = 29;         // height of one shelf
const PLANK = 2.2, SIDE = 1.8, DEPTH = 25, FRONT = -1.4;
const FULL = [30, 40], QUICK = [3, 5]; // light directions, lamp and room: at rest and in motion

const DYES = ['#5b1f1a', '#1f3a34', '#22304f', '#6b4a22', '#3c2a3e', '#2b2b2d', '#6e2f22', '#3f4a2a', '#8a7a5c', '#264653'];
export const hash = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; };

// Physical shape of a book, fixed by its id so it always looks the same.
export function bodyOf(b) {
  const h = hash(b.id), pick = (n, s) => (h >>> s) % n;
  return {
    style: ['leather', 'linen', 'jacket', 'leather', 'linen'][pick(5, 3)],
    dye: DYES[pick(DYES.length, 7)],
    tall: 20.5 + pick(10, 12) * 0.42,
    thick: Math.min(5, 2.9 + b.pages / 260 + pick(4, 17) * 0.12),
  };
}

// Puts every kind of book on its own shelf, or on several when it does not fit. Every shelf keeps room for one book to
// stand face-out, so choosing a book never moves another to a different shelf.
const FACE = 19.5;
export function arrange(kinds, widthPx, minRows) {
  const inner = widthPx / PX - SIDE * 2 - 2 - FACE, rows = [];
  for (const { id, name, books } of kinds) {
    let row, x;
    const next = () => { rows.push(row = Object.assign([], { kind: id, name })); x = 0; };
    next();
    for (const book of books) {
      const body = bodyOf(book);
      if (x + body.thick > inner && x) next();
      row.push({ book, body, turn: 0, speed: 0, goal: 0, ease: 0, dx: 0, dl: 0 });
      x += body.thick + 0.06;
    }
  }
  while (rows.length < minRows) rows.push([]);
  return rows;
}

// Poses every book of a shelf. turn 0 is spine out, 1 is cover out. A turning book swings around its spine and pushes
// the books on its right aside by exactly the room it needs. The last book leans on its neighbour.
// After a book moved, ease runs from 1 to 0 and carries the others from their old place (dx, dl) to the new one.
function pose(row) {
  let x = SIDE + 1;
  row.forEach((s, i) => {
    const t = s.turn, a = t * (Math.PI / 2 - 0.1), th = s.body.thick, prev = row[i - 1];
    const lean = i > 1 && i === row.length - 1 ? 0.13 * (1 - t) * (1 - prev.turn) : 0;
    x += t * 0.9 + (lean && Math.min(prev.body.tall, s.body.tall) * Math.sin(lean));
    const wide = Math.cos(a) * th + Math.sin(a) * s.deep;
    s.at = { x, w: wide, lean };
    s.mesh?.position.set(x + s.ease * s.dx, PLANK + 0.01, -setBack(s) - Math.sin(a) * th - t * 1.2 + 4 * Math.sin(Math.PI * Math.min(1, Math.max(0, t))));
    s.mesh?.rotation.set(0, -a, lean + s.ease * s.dl);
    x += wide + 0.06 + t * 0.9;
  });
}

let gl; // renderer and shared materials, made once
async function setup() {
  const loader = new THREE.TextureLoader();
  const tex = async (name, size, srgb) => {
    const t = await loader.loadAsync(new URL(`tex/${name}.jpg`, import.meta.url).href);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / size, 1 / size); // size: centimetres one tile covers
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const [wood, woodN, leather, leatherN, linen, linenN] = await Promise.all([
    tex('wood', 48, true), tex('wood-n', 48), tex('leather', 11, true), tex('leather-n', 11), tex('linen', 9, true), tex('linen-n', 9)]);
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, preserveDrawingBuffer: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  return { renderer, wood, woodN, leather, leatherN, linen, linenN };
}

function woodMat(tint, dx, dy, turn = 0) {
  const map = gl.wood.clone(), normalMap = gl.woodN.clone();
  for (const t of [map, normalMap]) { t.offset.set(dx, dy); t.rotation = turn; }
  return new THREE.MeshStandardMaterial({ map, normalMap, color: tint, roughness: 0.5 });
}
// A box whose texture coordinates are centimetres, so the grain keeps its true size.
function board(w, h, d, mat, shift = 0) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv, n = g.attributes.normal, p = g.attributes.position;
  for (let i = 0; i < uv.count; i++) {
    const X = p.getX(i), Y = p.getY(i), Z = p.getZ(i);
    if (Math.abs(n.getX(i)) > 0.5) uv.setXY(i, Y + shift, Z);
    else if (Math.abs(n.getY(i)) > 0.5) uv.setXY(i, X, Z);
    else uv.setXY(i, X, Y + shift);
  }
  const m = new THREE.Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

function clothMat({ style, dye }) {
  if (style === 'jacket') return new THREE.MeshStandardMaterial({ color: dye, roughness: 0.38 });
  const L = style === 'leather';
  return new THREE.MeshStandardMaterial({ color: dye, map: L ? gl.leather : gl.linen, normalMap: L ? gl.leatherN : gl.linenN,
    normalScale: new THREE.Vector2(1.3, 1.3), roughness: L ? 0.42 : 0.92 });
}

// Outline of the rounded spine seen from above. z runs to the viewer.
const bulge = th => 0.16 * th + 0.15;
const arc = (th, u) => { const b = bulge(th), k = u * 2 - 1; return [u * th, -b * k * k]; };

function extrude(points, height, bevel = 0) {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: height - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 1 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, bevel, 0);
  return g;
}

function titleCanvas(name, body, inkOnly) {
  const S = 44, c = document.createElement('canvas'); // pixels per centimetre
  c.width = Math.round(body.thick * S);
  c.height = Math.round(body.tall * S);
  const x = c.getContext('2d'), W = c.width, H = c.height, h = hash(name);
  x.fillStyle = x.strokeStyle = '#fff';
  const rule = (y, t) => x.fillRect(W * 0.06, y * S, W * 0.88, t);
  if (body.style !== 'jacket') for (const y of [1.1, body.tall - 1.3]) { rule(y, 5); rule(y + 0.22, 2); }
  if (body.style === 'leather') { // small ornament between the raised bands
    for (const y of [body.tall * 0.86]) {
      x.save(); x.translate(W / 2, y * S); x.rotate(Math.PI / 4); x.strokeRect(-S * .3, -S * .3, S * .6, S * .6); x.fillRect(-S * .13, -S * .13, S * .26, S * .26); x.restore();
    }
  } else { x.beginPath(); x.arc(W / 2, H - 2.4 * S, S * 0.32, 0, 7); h & 1 ? x.fill() : (x.lineWidth = 4, x.stroke()); }

  const text = name.replace(/[_\s]+/g, ' ').trim();
  const [from, to] = body.style === 'leather' ? [body.tall * 0.215, body.tall * 0.76] : [2.2, body.tall - 3.6];
  const room = (to - from) * S, font = px => `700 ${px}px Myeongjo,serif`;
  x.textBaseline = 'middle';
  x.textAlign = 'center';
  const upright = /[가-힣\u3040-\u30ff\u4e00-\u9fff]/.test(text) && !/[A-Za-z]{3}/.test(text) && text.length <= 14;
  let px = Math.min(W * 0.5, S * 1.55);
  if (upright) {
    px = Math.min(px, room / (text.length * 1.12));
    x.font = font(px);
    const total = [...text].reduce((s, ch) => s + (ch === ' ' ? 0.45 : 1.12) * px, 0);
    let y = from * S + (room - total) / 2;
    for (const ch of text) { const step = (ch === ' ' ? 0.45 : 1.12) * px; x.fillText(ch, W / 2, y + step / 2); y += step; }
  } else { // reads top to bottom, on one or two lines
    x.translate(W / 2, (from * S) + room / 2);
    x.rotate(Math.PI / 2);
    x.font = font(px);
    let lines = [text];
    if (x.measureText(text).width > room) {
      const words = text.split(' '); // break where the longer line is shortest
      const wide = l => Math.max(...l.map(t => x.measureText(t).width));
      for (let i = 1; i < words.length; i++) {
        const l = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
        if (lines.length === 1 || wide(l) < wide(lines)) lines = l;
      }
      px = Math.min(px, W * 0.33);
      x.font = font(px);
      const widest = Math.max(...lines.map(l => x.measureText(l).width));
      px = Math.max(S * 0.5, px * Math.min(1, room / widest));
      x.font = font(px);
      lines = lines.map(l => { while (x.measureText(l).width > room && l.length > 2) l = l.slice(0, -2) + '…'; return l; });
    }
    lines.forEach((l, i) => x.fillText(l, 0, (i - (lines.length - 1) / 2) * px * 1.25));
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const paperMat = () => new THREE.MeshStandardMaterial({ color: '#e6d9bd', roughness: 0.95 });
const add = (group, geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; group.add(m); return m; };

function ribbon(group, x, z, back) { // back: how far behind the shelf edge the book stands
  const mat = new THREE.MeshStandardMaterial({ color: '#a5211c', roughness: 0.45, side: THREE.DoubleSide });
  const path = [[0.5, z - 1], [0.07, z + 0.1], [0.07, back + 0.04], [-0.12, back + 0.14], [-1.7, back + 0.16]]; // out of the book, over the shelf edge
  const g = new THREE.PlaneGeometry(0.55, 1, 1, path.length - 1), p = g.attributes.position;
  path.forEach(([y, zz], i) => { for (const k of [0, 1]) p.setXYZ(i * 2 + k, x + (k ? 0.3 : -0.3) + i * 0.03, y, zz); });
  g.computeVertexNormals();
  add(group, g, mat);
}

const setBack = slot => -FRONT + (hash(slot.book.id) % 5) * 0.12;

function makeBook(slot, cover) {
  const { book, body } = slot;
  const { thick: th, tall, style } = body, c = 0.28, D = slot.deep, b = bulge(th), g = new THREE.Group();
  const curve = Array.from({ length: 17 }, (_, i) => arc(th, i / 16));
  add(g, extrude([[0, -D], ...curve, [th, -D], [th - c, -D], [th - c, -b - 0.5], [c, -b - 0.5], [c, -D]], tall, 0.05), clothMat(body));
  const pages = add(g, new THREE.BoxGeometry(th - c * 2, tall - 0.7, D - b - 1), paperMat());
  pages.position.set(th / 2, tall / 2, -(D + b) / 2);
  if (style === 'leather') for (const f of [0.1, 0.2, 0.78, 0.92]) { // raised bands
    const y = tall * (1 - f);
    const ring = [...curve.map(([x, z]) => [x, z + 0.17]), ...curve.map(([x, z]) => [x, z - 0.1]).reverse()];
    add(g, extrude(ring, 0.42, 0.06), clothMat(body)).position.y = y;
  }
  const face = new THREE.PlaneGeometry(th, tall, 24, 1), p = face.attributes.position;
  for (let i = 0; i < p.count; i++) { const [x, z] = arc(th, face.attributes.uv.getX(i)); p.setXYZ(i, x, p.getY(i) + tall / 2, z + 0.03); }
  face.computeVertexNormals();
  const pale = new THREE.Color(body.dye).getHSL({}, THREE.SRGBColorSpace).l > 0.42;
  const foil = add(g, face, new THREE.MeshStandardMaterial({ map: titleCanvas(book.name, body), transparent: true,
    color: style === 'jacket' ? '#efe7d6' : pale ? '#2c2018' : '#d8ab58', metalness: style === 'jacket' || pale ? 0 : 0.45, roughness: 0.36 }));
  foil.castShadow = false;
  if (cover) {
    const map = new THREE.CanvasTexture(cover);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const w = D - 0.45, over = (cover.width / cover.height) / (w / tall); // crop what does not fit the board
    if (over > 1) map.repeat.x = 1 / over; else { map.repeat.y = over; map.offset.y = 1 - over; }
    const plate = add(g, new THREE.PlaneGeometry(w, tall).rotateY(Math.PI / 2), new THREE.MeshStandardMaterial({ map, roughness: 0.42 }));
    plate.position.set(th + 0.012, tall / 2, -0.45 - w / 2);
    const groove = add(g, new THREE.PlaneGeometry(0.22, tall).rotateY(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#000', transparent: true, opacity: 0.25 }));
    groove.position.set(th + 0.024, tall / 2, -1.35);
    plate.castShadow = groove.castShadow = false;
  }
  if (book.mark) ribbon(g, th / 2, 0, setBack(slot));
  return g;
}

function buildRow(row, W, covers, n) {
  const s = new THREE.Scene();
  const dark = '#5c4636', mid = '#7a5c46';
  const at = (m, x, y, z) => { m.position.set(x, y, z); s.add(m); };
  at(board(W, PLANK, DEPTH, woodMat(mid, n * 0.37, n * 0.21)), W / 2, PLANK / 2, -DEPTH / 2);
  at(board(W, PLANK, DEPTH, woodMat(mid, n * 0.37 + 0.37, n * 0.21 + 0.21)), W / 2, ROW + PLANK / 2, -DEPTH / 2);
  at(board(W, ROW * 1.4, 1, woodMat(dark, n * 0.13, n * 0.6)), W / 2, ROW / 2, -DEPTH - 0.5);
  for (const x of [SIDE / 2, W - SIDE / 2]) at(board(SIDE, ROW * 1.4, DEPTH + 0.5, woodMat(mid, 0.2 + x / W, 0, Math.PI / 2), -n * ROW) /* one long upright */, x, ROW / 2, -DEPTH / 2 + 0.3);
  for (const slot of row) {
    const cover = covers.get(slot.book.id);
    slot.deep = Math.min(17.5, Math.max(13, slot.body.tall * (cover ? cover.width / cover.height : 0.7)));
    slot.mesh = makeBook(slot, cover);
    s.add(slot.mesh);
  }
  pose(row);
  return s;
}

const fract = v => v - Math.floor(v);
function lightDirs(KEY, DOME) {
  const out = [];
  for (let i = 0; i < KEY; i++) { // a lamp above and to the left, about a metre wide
    const a = i * 2.39996, r = Math.sqrt((i + 0.5) / KEY) * 0.42;
    out.push({ d: [-0.55 + Math.cos(a) * r, 0.62 + Math.sin(a) * r, 1], c: '#ffe3c0', k: 1.25 / KEY });
  }
  for (let i = 0; i < DOME; i++) { // the room: light from everywhere in front
    const a = i * 2.39996, r = Math.sqrt((i + 0.5) / DOME);
    out.push({ d: [Math.cos(a) * r, Math.sin(a) * r * 0.9 + 0.1, Math.sqrt(1 - r * r) + 0.08], c: '#e4e2e0', k: 0.62 / DOME });
  }
  return out;
}

// A bookcase inside host. pick(id) is called for a tap on a spine, open(id, rect) for a tap on the book facing out,
// move([[id, kind], ...]) with all books in their new order after a drag, label(kind) for a tap on a nameplate.
export function createShelf(host, { pick, open, move, label }) {
  let rows = [], views = [], W, w, h, sizes, sum, raf = 0, last = 0, refine = null, running = false, build = 0, shape = '';
  const cam = new THREE.PerspectiveCamera(), dist = 120, near = 60, eye = ROW * 0.6;
  const light = new THREE.DirectionalLight();
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 1024);
  light.shadow.normalBias = 0.03;
  light.shadow.bias = -0.0006;
  light.shadow.radius = 5;

  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const pass = (frag, extra) => {
    const m = new THREE.ShaderMaterial({ uniforms: { t: { value: null } }, depthTest: false, depthWrite: false, ...extra,
      vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: `uniform sampler2D t; varying vec2 v; void main(){ vec3 c = texture2D(t, v).rgb; ${frag} }` });
    const s = new THREE.Scene();
    s.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m));
    return (src, dst) => { m.uniforms.t.value = src.texture; gl.renderer.setRenderTarget(dst); gl.renderer.render(s, quadCam); };
  };
  const addUp = pass('gl_FragColor = vec4(c, 1.);', { blending: THREE.AdditiveBlending });
  // Filmic curve, then sRGB.
  const develop = pass('c = clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14), 0., 1.); gl_FragColor = vec4(pow(c, vec3(1./2.2)), 1.);');

  const start = size => { gl.renderer.autoClear = true; gl.renderer.setClearColor(0, 1); gl.renderer.setRenderTarget(size.sum); gl.renderer.clear(); };
  function sample(scene, size, { d, c, k }, i) {
    const { renderer } = gl;
    if (light.parent !== scene) scene.add(light, light.target);
    light.target.position.set(W / 2, ROW / 2, -8);
    light.position.copy(light.target.position).add(new THREE.Vector3(...d).normalize().multiplyScalar(100));
    light.color.set(c);
    light.intensity = k * Math.PI;
    // The front of the shelf fills the canvas exactly; a sub-pixel shift per sample smooths the edges.
    const px = W / size.w, jx = (fract(i * 0.7548) - 0.5) * px, jy = (fract(i * 0.5698) - 0.5) * px, f = near / dist;
    cam.projectionMatrix.makePerspective((-W / 2 + jx) * f, (W / 2 + jx) * f, (ROW - eye + jy) * f, (-eye + jy) * f, near, 200);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    renderer.autoClear = true;
    renderer.setRenderTarget(size.one);
    renderer.render(scene, cam);
    renderer.autoClear = false;
    addUp(size.one, size.sum);
  }
  function print(view, size, alpha = 1) {
    gl.renderer.autoClear = true;
    gl.renderer.setViewport(0, 0, size.w, size.h);
    develop(size.sum, null);
    view.ctx.globalAlpha = alpha;
    view.ctx.drawImage(gl.renderer.domElement, 0, h - size.h, size.w, size.h, 0, 0, w, h);
    view.ctx.globalAlpha = 1;
  }
  const paint = v => { start(sizes.low); quick.forEach((l, i) => sample(v.scene, sizes.low, l, i)); print(v, sizes.low); };
  const full = lightDirs(...FULL), quick = lightDirs(...QUICK);

  function frame(now) {
    raf = 0;
    if (!running || !gl) return;
    const gone = now - last, dt = Math.min(1 / 30, gone / 1000);
    last = now;
    let moving = false;
    for (const v of views) {
      let row = v.dirty;
      v.dirty = false;
      for (const s of v.slots) {
        if (s.ease) { s.ease = s.ease < 0.01 ? 0 : s.ease * Math.exp(-11 * dt); row = true; }
        if (s.turn === s.goal && !s.speed) continue;
        for (let k = 0; k < 2; k++) { // a spring just short of bouncing; a new choice midway simply changes its goal
          s.speed += (42 * (s.goal - s.turn) - 11.8 * s.speed) * dt / 2;
          s.turn += s.speed * dt / 2;
        }
        if (Math.abs(s.goal - s.turn) < 0.0015 && Math.abs(s.speed) < 0.01) { s.turn = s.goal; s.speed = 0; }
        row = true;
      }
      if (!row) continue;
      moving = true;
      pose(v.slots);
      v.fine = false;
      if (refine?.view === v) refine = null;
      paint(v);
    }
    if (!moving) {
      refine ||= (view => view && { view, n: 0, fade: 0 })(views.find(v => !v.fine));
      if (refine) {
        const r = refine;
        if (!r.n) start(sizes.high);
        for (let k = 0; k < 7 && r.n < full.length; k++, r.n++) sample(r.view.scene, sizes.high, full[r.n], r.n);
        if (r.n === full.length) { // blend from the quick picture into the finished one
          r.fade++;
          print(r.view, sizes.high, r.view.shown ? Math.min(1, r.fade / 6) : 1);
          if (!r.view.shown || r.fade >= 6) { r.view.shown = r.view.fine = true; refine = null; }
        }
      }
    }
    if (moving || views.some(v => !v.fine)) raf = requestAnimationFrame(frame);
  }
  const wake = () => { if (!raf && running) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  function placeButtons() { // real buttons over the picture, where the books will come to rest
    for (const v of views) {
      const now = v.slots.map(s => s.turn);
      v.slots.forEach(s => { s.turn = s.goal; });
      pose(v.slots);
      for (const s of v.slots) {
        Object.assign(s.button.style, { left: (s.at.x - (s.at.lean ? 2.5 : 0)) * PX + 'px', width: (s.at.w + (s.at.lean ? 2.5 : 0)) * PX + 'px',
          top: (ROW - PLANK - s.body.tall - 0.6) * PX + 'px', height: (s.body.tall + 0.6) * PX + 'px' });
        s.button.setAttribute('aria-label', s.book.name + (s.goal ? ', 펼치기' : ', 꺼내기'));
      }
      v.slots.forEach((s, i) => { s.turn = now[i]; });
      pose(v.slots);
    }
  }
  function select(id) {
    for (const s of views.flatMap(v => v.slots)) {
      s.goal = s.book.id === id ? 1 : 0;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches && s.turn !== s.goal) { s.turn = s.goal - 0.002; s.speed = 0; }
    }
    placeButtons();
    wake();
  }
  // ---------- moving a book: hold it, then drag ----------
  let drag = null, dropped = 0;
  // Where a standing book is seen on its shelf, in pixels. It stands a little behind the front edge.
  function seen(s) {
    const k = dist / (dist + setBack(s) + s.turn * 1.2), x = s.at.x + s.ease * s.dx;
    return { left: (W / 2 + (x - W / 2) * k) * PX, bottom: (ROW - eye - (PLANK - eye) * k) * PX, width: s.at.w * k * PX, height: s.body.tall * k * PX };
  }
  // Changes the shelves, then lets every other book glide from where it was.
  function shuffle(change) {
    const was = new Map(views.flatMap(v => v.slots).map(s => [s, [s.at.x + s.ease * s.dx, s.at.lean + s.ease * s.dl]]));
    change();
    for (const v of views) {
      pose(v.slots);
      for (const s of v.slots) {
        const [x, lean] = was.get(s);
        s.dx = x - s.at.x;
        s.dl = lean - s.at.lean;
        s.ease = s !== drag.slot && Math.abs(s.dx) + Math.abs(s.dl) > 0.001 ? 1 : 0;
      }
      pose(v.slots);
    }
    wake();
  }
  function lift() {
    const { slot, view } = drag, r = seen(slot), q = w / (W * PX), box = view.el.getBoundingClientRect();
    const ghost = document.createElement('canvas'), c = ghost.getContext('2d');
    ghost.width = Math.round(r.width * q);
    ghost.height = Math.round(r.height * q);
    c.translate(0, ghost.height);
    c.rotate(slot.at.lean); // a leaning book is picked up straight
    c.drawImage(view.ctx.canvas, -r.left * q, -r.bottom * q);
    ghost.className = 'ghost';
    Object.assign(ghost.style, { left: box.left + r.left + 'px', top: box.top + r.bottom - r.height + 'px', width: r.width + 'px', height: r.height + 'px' });
    document.body.append(ghost);
    Object.assign(drag, { ghost, left: box.left + r.left, top: box.top + r.bottom - r.height, w: r.width, h: r.height });
    slot.mesh.visible = false;
    view.dirty = true;
    document.documentElement.classList.add('dragging');
    navigator.vibrate?.(15);
    drag.scroll = setInterval(() => { // near the top or bottom edge the bookcase scrolls along
      const by = drag.y < 120 ? -9 : drag.y > innerHeight - 130 ? 9 : 0;
      if (by) { scrollBy(0, by); aim(); }
    }, 16);
    aim();
    wake();
  }
  function aim() {
    const { slot, ghost } = drag, dx = drag.x - drag.x0, dy = drag.y - drag.y0;
    ghost.style.transform = `translate(${dx}px,${dy}px) scale(1.05)`;
    const y = drag.top + dy + drag.h / 2, at = (drag.left + dx + drag.w / 2 - host.getBoundingClientRect().left) / PX;
    const v = views.find(v => { const b = v.el.getBoundingClientRect(); return y >= b.top && y < b.bottom; });
    if (!v || v.slots.kind === undefined) return;
    let x = SIDE + 1, i = 0;
    for (const s of v.slots) if (s !== slot) {
      const wide = s.goal ? s.deep + 2 : s.body.thick;
      if (x + wide / 2 < at) i++;
      x += wide + 0.06;
    }
    for (const o of views) o.plate?.classList.toggle('aim', o === v);
    if (v === drag.view && i === v.slots.indexOf(slot)) return;
    shuffle(() => {
      drag.view.slots.splice(drag.view.slots.indexOf(slot), 1);
      v.slots.splice(i, 0, slot);
      v.scene.add(slot.mesh);
      drag.view = v;
    });
  }
  function letGo() { // ends a drag at once
    if (!drag) return;
    clearTimeout(drag.timer);
    clearInterval(drag.scroll);
    drag.ghost?.remove();
    for (const o of views) o.plate?.classList.remove('aim');
    document.documentElement.classList.remove('dragging');
    drag = null;
  }
  async function release() {
    const d = drag, { slot, view, ghost } = d;
    if (!ghost) return letGo();
    clearInterval(d.scroll);
    d.done = true;
    dropped = performance.now();
    const r = seen(slot), box = view.el.getBoundingClientRect();
    await ghost.animate({ transform: `translate(${box.left + r.left - d.left}px,${box.top + r.bottom - r.height - d.top}px) rotate(${-slot.at.lean}rad)` },
      { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 200, easing: 'ease-out', fill: 'forwards' }).finished;
    if (drag !== d) return;
    slot.mesh.visible = true;
    for (const s of view.slots) view.el.append(s.button);
    placeButtons();
    if (gl) paint(view);
    view.dirty = true;
    letGo();
    wake();
    move(views.flatMap(v => v.slots.map(s => [s.book.id, v.slots.kind])));
  }
  host.addEventListener('pointerdown', e => {
    if (drag || !e.isPrimary || e.button || !gl) return;
    const view = views.find(v => v.slots.some(s => s.button === e.target));
    if (!view) return;
    drag = { id: e.pointerId, view, slot: view.slots.find(s => s.button === e.target), x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, timer: setTimeout(lift, 350) };
  });
  addEventListener('pointermove', e => {
    if (e.pointerId !== drag?.id || drag.done) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.ghost) aim();
    else if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) > 10) { clearTimeout(drag.timer); drag = null; } // a scroll
  });
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => { if (e.pointerId === drag?.id && !drag.done) release(); });
  host.addEventListener('touchmove', e => { if (drag?.ghost) e.preventDefault(); }, { passive: false }); // no scrolling with a book in hand
  host.addEventListener('contextmenu', e => { if (e.target.id !== 'kindName') e.preventDefault(); });
  host.addEventListener('click', e => { if (performance.now() - dropped < 400) { e.stopPropagation(); e.preventDefault(); } }, true);

  function drop() {
    for (const v of views) v.scene.traverse(o => {
      if (o.isLight) return;
      o.geometry?.dispose();
      for (const m of [o.material].flat()) if (m) { if (m.map?.isCanvasTexture) m.map.dispose(); m.dispose(); }
    });
    views = [];
    refine = null;
  }
  async function set(kinds, covers, selected, room) { // room: visible height in pixels
    const my = ++build;
    if (!gl) {
      gl = await setup();
      gl.renderer.domElement.addEventListener('webglcontextlost', () => { gl = null; sizes = null; shape = ''; });
    }
    await document.fonts.load('700 40px Myeongjo', '책').catch(() => {});
    if (my !== build) return;
    const width = host.clientWidth, dpr = Math.min(2, devicePixelRatio || 1), before = PX;
    // Shelves get smaller, down to 8 pixels per centimetre, before the bookcase has to scroll.
    const least = Math.max(1, Math.round(room / (ROW * 12))), most = Math.max(least, Math.floor(room / (ROW * 8)));
    let next;
    for (let n = least; n <= most; n++) {
      PX = room / n / ROW;
      next = arrange(kinds, width, n);
      if (next.length <= n) break;
    }
    const looks = rows => JSON.stringify([width, dpr, PX, rows.map(r => [r.kind, r.name, r.map(({ book: b }) => [b.id, b.name, !!b.mark, b.cover.length])])]);
    if (shape && before === PX && looks(views.map(v => v.slots)) === looks(next) && shape === width + '/' + dpr) { // nothing to rebuild
      running = true;
      return select(selected);
    }
    shape = width + '/' + dpr;
    letGo();
    drop();
    rows = next;
    W = width / PX;
    w = Math.round(width * dpr);
    h = Math.round(ROW * PX * dpr);
    const { renderer } = gl;
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    for (const s of Object.values(sizes || {})) { s.one.dispose(); s.sum.dispose(); }
    const target = (a, b) => new THREE.WebGLRenderTarget(a, b, { type: THREE.HalfFloatType });
    const size = q => { const a = Math.round(w * q), b = Math.round(h * q); return { w: a, h: b, one: target(a, b), sum: target(a, b) }; };
    sizes = { high: size(1), low: size(0.7) };
    cam.position.set(W / 2, eye, dist);
    Object.assign(light.shadow.camera, { left: -W / 2 - 6, right: W / 2 + 6, top: 30, bottom: -30, near: 1, far: 220 });
    light.shadow.camera.updateProjectionMatrix();
    for (const slot of rows.flat()) slot.turn = slot.goal = slot.book.id === selected ? 1 : 0;
    host.replaceChildren(...rows.map((slots, n) => {
      const el = document.createElement('div'), canvas = document.createElement('canvas');
      el.className = 'plank';
      el.style.height = ROW * PX + 'px';
      canvas.width = w;
      canvas.height = h;
      el.append(canvas);
      for (const s of slots) {
        const b = s.button = document.createElement('button');
        b.dataset.id = s.book.id;
        b.onclick = () => s.goal ? open(s.book.id, b.getBoundingClientRect()) : pick(s.book.id);
        el.append(b);
      }
      let plate;
      if (slots.kind !== undefined) el.dataset.kind = slots.kind;
      if (slots.name) { // brass nameplate on the edge of the shelf
        plate = document.createElement(slots.kind ? 'button' : 'span');
        plate.className = 'plate';
        plate.textContent = slots.name;
        const tall = Math.min(20, PLANK * PX - 2);
        Object.assign(plate.style, { height: tall + 'px', lineHeight: tall + 'px', bottom: (PLANK * PX - tall) / 2 + 'px' });
        plate.onclick = () => slots.kind && label(slots.kind);
        el.append(plate);
      }
      views.push({ slots, el, plate, ctx: canvas.getContext('2d'), scene: buildRow(slots, W, covers, n), fine: false, shown: false });
      return el;
    }));
    placeButtons();
    for (const v of views) { paint(v); v.shown = true; } // a quick picture at once, so a rebuild never flashes
    running = true;
    wake();
  }
  return { set, select, pause: () => { running = false; }, resume: () => { running = true; wake(); }, get busy() { return !!raf || !!drag; } };
}
