// The hero picture: Australia as a concrete slab, every large listed company a tower at its head office,
// and one provider as a mast. When the provider is struck, cables run from the mast to every company
// that stands on it, those towers turn red and sink, and the total counts up beside it.
// One WebGL canvas, paused off screen, still SVG when WebGL or motion is not available.

import { plane, layoutTowers, createMap } from './geo.js';
import { reduced } from './lib.js';

const S = 0.1;           // plane units to world units
const SQ = 1;            // no squash in 3D, the camera gives the oblique
const RED = [1.0, 0.27, 0.21];
const BONE = [0.93, 0.925, 0.9];
const DIM = [0.56, 0.555, 0.54];

function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

export async function mountHero(host, opts) {
  if (reduced() || !hasWebGL()) return mountStill(host, { companies: opts.companies });
  try { return await mount3d(host, opts); }
  catch {
    host.querySelectorAll('canvas').forEach((c) => c.remove());
    if (opts.onLabel) opts.onLabel(-9999, -9999);
    return mountStill(host, { companies: opts.companies, animate: true });
  }
}

async function mount3d(host, { companies, rings, onLabel, reserve: reserveFn }) {
  const T = await import('/vendor/three.min.js');
  const yieldFrame = () => new Promise((r) => setTimeout(r, 0));
  await yieldFrame();

  const canvas = document.createElement('canvas');
  canvas.className = 'hero-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  host.appendChild(canvas);

  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.6));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = false; // real time shadows cost a long first draw; a flat shadow copy below does the job
  renderer.shadowMap.type = T.PCFSoftShadowMap;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(30, 1, 0.1, 60);
  const world = new T.Group();
  scene.add(world);

  scene.add(new T.HemisphereLight(0xf4f2ea, 0x24221f, 1.0));
  const sun = new T.DirectionalLight(0xfff6ea, 2.4);
  sun.position.set(-2.4, 4.2, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  const sc = sun.shadow.camera; sc.left = -2.6; sc.right = 2.6; sc.top = 2.6; sc.bottom = -2.6; sc.near = 0.5; sc.far = 12;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.01;
  world.add(sun); world.add(sun.target);
  renderer.shadowMap.autoUpdate = false; // the light turns with the country, so shadows change only when towers move
  const rim = new T.DirectionalLight(0xffd9cf, 0.55); rim.position.set(3, 1.2, -3); scene.add(rim);

  // The slab: the country cut out of concrete.
  const DEPTH = 0.11;
  const thin = (r) => (r.length > 300 ? r.filter((_, i) => i % 5 === 0) : r);
  const shapes = rings.map((r) => {
    const sh = new T.Shape();
    thin(r).forEach(([lo, la], i) => { const [x, y] = plane(lo, la); const p = [x * S, -y * S * SQ]; i ? sh.lineTo(p[0], p[1]) : sh.moveTo(p[0], p[1]); });
    return sh;
  });
  const slabGeo = new T.ExtrudeGeometry(shapes, { depth: DEPTH, bevelEnabled: false, curveSegments: 1 });
  const slab = new T.Mesh(slabGeo, [
    new T.MeshStandardMaterial({ color: 0xc4c3bc, roughness: 0.92, metalness: 0 }),
    new T.MeshStandardMaterial({ color: 0x77766f, roughness: 0.85, metalness: 0 }),
  ]);
  slab.rotation.x = -Math.PI / 2;
  slab.position.y = -DEPTH;
  slab.receiveShadow = true;
  world.add(slab);

  // A soft shadow under the slab so it floats.
  const floor = new T.Mesh(new T.ShapeGeometry(shapes, 1), new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(0.16, -0.62, 0.12); floor.scale.set(1.02, 1.02, 1);
  world.add(floor);
  slab.castShadow = true;

  await yieldFrame();
  // Towers: one instanced draw.
  const maxCap = Math.max(1, ...companies.map((c) => c.market_cap_aud || 0));
  const towers = layoutTowers(companies, 0.36, rings).map((t) => ({
    ...t, wx: t.x * S, wz: t.y * S * SQ,
    h: 0.04 + 0.9 * Math.sqrt((t.c.market_cap_aud || 0) / maxCap),
    k: 1, kTo: 1, col: [...BONE], colTo: [...BONE],
  }));
  const bx = new T.BoxGeometry(0.021, 1, 0.021); bx.translate(0, 0.5, 0);
  const inst = new T.InstancedMesh(bx, new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.05 }), towers.length);
  inst.castShadow = true; inst.receiveShadow = true;
  inst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  const m4 = new T.Matrix4(), q = new T.Quaternion(), v = new T.Vector3(), sc3 = new T.Vector3();
  const colors = new Float32Array(towers.length * 3);
  inst.instanceColor = new T.InstancedBufferAttribute(colors, 3);
  inst.instanceColor.setUsage(T.DynamicDrawUsage);
  function writeTower(i) {
    const t = towers[i];
    v.set(t.wx, 0, t.wz); sc3.set(1, t.h * t.k, 1);
    m4.compose(v, q, sc3); inst.setMatrixAt(i, m4);
    colors[i * 3] = t.col[0]; colors[i * 3 + 1] = t.col[1]; colors[i * 3 + 2] = t.col[2];
  }
  towers.forEach((_, i) => writeTower(i));
  world.add(inst);

  // The mast: the provider everything hangs from.
  const MAST = new T.Vector3(0.05, 1.42, -0.15);
  const mastMat = new T.MeshStandardMaterial({ color: 0xe9e7e0, roughness: 0.4, metalness: 0.2 });
  const mast = new T.Mesh(new T.CylinderGeometry(0.006, 0.012, MAST.y, 10), mastMat);
  mast.position.set(MAST.x, MAST.y / 2, MAST.z); mast.castShadow = true; world.add(mast);
  const node = new T.Mesh(new T.SphereGeometry(0.03, 20, 14), new T.MeshBasicMaterial({ color: 0xff4436 }));
  node.position.copy(MAST); world.add(node);
  const foot = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, 0.01, 24), mastMat);
  foot.position.set(MAST.x, 0.005, MAST.z); world.add(foot);

  // Cables.
  const N = towers.length;
  const cabPos = new Float32Array(N * 6);
  const cabGeo = new T.BufferGeometry();
  cabGeo.setAttribute('position', new T.BufferAttribute(cabPos, 3).setUsage(T.DynamicDrawUsage));
  cabGeo.setDrawRange(0, 0);
  const cabMat = new T.LineBasicMaterial({ color: 0xff4436, transparent: true, opacity: 0.85 });
  const cables = new T.LineSegments(cabGeo, cabMat);
  cables.frustumCulled = false;
  world.add(cables);

  let run = null; // { list: [{i, t0}], start }
  function strike(symbols) {
    lastSymbols = symbols;
    if (still) return still.strike(symbols);
    if (dead) return;
    const set = new Set(symbols);
    const now = performance.now();
    const list = towers.map((t, i) => ({ t, i })).filter(({ t }) => set.has(t.c.symbol))
      .sort((a, b) => (b.t.c.market_cap_aud || 0) - (a.t.c.market_cap_aud || 0))
      .map(({ i }, k) => ({ i, t0: now + 250 + k * 34 }));
    towers.forEach((t) => { t.kTo = 1; t.colTo = set.size ? [...DIM] : [...BONE]; });
    run = { list, start: now };
    cabGeo.setDrawRange(0, list.length * 2);
    wake();
  }

  // Sizing and framing: the country sits right of the words on wide screens, above them on narrow ones.
  let W = 1, H = 1;
  // Extents of the model in world units (slab, mast, floating shadow), used to frame it.
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
  rings.forEach((r) => r.forEach(([lo, la]) => { const [x, y] = plane(lo, la); xmin = Math.min(xmin, x * S); xmax = Math.max(xmax, x * S); zmin = Math.min(zmin, y * S); zmax = Math.max(zmax, y * S); }));
  const corners = [];
  for (const x of [xmin, xmax]) for (const z of [zmin, zmax]) {
    corners.push([x, -DEPTH, z], [x, MAST.y + 0.05, z], [x + 0.16, -0.62, z + 0.12]);
  }
  const pv = new T.Vector3();
  function bounds() {
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
    for (const ang of [-0.15, 0.05]) {
      const c = Math.cos(ang), sn = Math.sin(ang);
      for (const [x, y, z] of corners) {
        pv.set(x * c + z * sn, y, -x * sn + z * c).project(camera);
        const sx = (pv.x * 0.5 + 0.5) * W, sy = (-pv.y * 0.5 + 0.5) * H;
        top = Math.min(top, sy); bottom = Math.max(bottom, sy); left = Math.min(left, sx); right = Math.max(right, sx);
      }
    }
    return { top, bottom, left, right };
  }
  function place(dist, offx, offy) {
    camera.position.set(0, dist * 0.56, dist * 0.83);
    camera.lookAt(0, 0.38, 0);
    camera.setViewOffset(W, H, offx, offy, W, H);
  }
  function resize() {
    if (!host.clientWidth) return;
    W = host.clientWidth; H = host.clientHeight;
    renderer.setSize(W, H, false);
    const aspect = W / H;
    camera.aspect = aspect;
    const wide = aspect > 1.15;
    if (!wide) {
      place(9.4 * Math.min(2.1, 1.25 / aspect), 0, H * 0.13);
      camera.updateProjectionMatrix();
      return;
    }
    // Wide: the model sits right of the words, its top under the header, its bottom (shadow included)
    // above the counter, which needs `reserve` pixels of clear background at the bottom right.
    const reserve = (reserveFn && reserveFn()) || 0;
    const topTarget = 96, leftMin = W * 0.5, rightMax = W - Math.max(24, W * 0.03);
    let dist = 9.4 * Math.max(1, 1.5 / aspect), offx = -W * 0.19, offy = 0;
    for (let k = 0; k < 24; k++) {
      place(dist, offx, offy);
      let bb = bounds();
      offy += bb.top - topTarget;
      offx += Math.min(0, bb.left - leftMin) + Math.max(0, bb.right - rightMax);
      place(dist, offx, offy);
      bb = bounds();
      const tooLow = bb.bottom > H - reserve, tooWide = bb.right - bb.left > rightMax - leftMin;
      if (!tooLow && !tooWide) break;
      dist *= 1.05;
    }
    camera.updateProjectionMatrix();
  }
  resize();
  const ro = new ResizeObserver(() => { resize(); shadowDirty = true; wake && wake(); }); ro.observe(host);

  const tmp = new T.Vector3();
  let visible = true, raf = 0, last = performance.now();
  // Quality: if frames run slow on this machine, drop to a lite mode (fewer pixels, no idle sway,
  // draw only while something moves). Decided once from the first second and a half of frames.
  let lite = false, samples = 0, sum = 0, shadowDirty = true, dead = false, still = null, lastSymbols = null;
  async function giveUp() {
    dead = true; ro.disconnect();
    canvas.remove(); renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss();
    if (onLabel) onLabel(-9999, -9999);
    still = await mountStill(host, { companies, animate: true });
    api.mode = 'still';
    if (lastSymbols) still.strike(lastSymbols);
  }
  function frame(now) {
    raf = 0;
    const raw = now - last;
    const dt = Math.min(0.05, raw / 1000); last = now;
    if (!lite && samples < 40) {
      if (samples > 3) sum += raw;
      samples++;
      // Far too slow (software drawing): hand over to the SVG picture, which plays the same story cheaply.
      if (samples === 16 && sum / 12 > 45) { giveUp(); return; }
      if (samples === 40 && sum / 36 > 30) { lite = true; renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1) * 0.75); resize(); shadowDirty = true; }
    }
    if (!lite) { world.rotation.y = Math.sin(now / 9000) * 0.09 - 0.05; node.scale.setScalar(1 + 0.18 * Math.sin(now / 260)); }
    let moving = false;

    if (run) {
      for (let j = 0; j < run.list.length; j++) {
        const { i, t0 } = run.list[j];
        const t = towers[i];
        const p = Math.max(0, Math.min(1, (now - t0) / 520));
        const e = 1 - Math.pow(1 - p, 3);
        const top = tmp.set(t.wx, t.h * t.k + 0.004, t.wz);
        cabPos.set([MAST.x, MAST.y, MAST.z, MAST.x + (top.x - MAST.x) * e, MAST.y + (top.y - MAST.y) * e, MAST.z + (top.z - MAST.z) * e], j * 6);
        if (p >= 1 && t.kTo === 1) { t.kTo = 0.74; t.colTo = [...RED]; t.k = 0.9; }
        if (p < 1) moving = true;
      }
      cabGeo.attributes.position.needsUpdate = true;
    }
    let dirty = false;
    for (let i = 0; i < N; i++) {
      const t = towers[i];
      const dk = (t.kTo - t.k) * Math.min(1, dt * 7);
      let dc = 0;
      for (let c = 0; c < 3; c++) { const d = (t.colTo[c] - t.col[c]) * Math.min(1, dt * 6); t.col[c] += d; dc += Math.abs(d); }
      if (Math.abs(dk) > 1e-4 || dc > 1e-4) { t.k += dk; writeTower(i); dirty = true; }
    }
    if (dirty) { inst.instanceMatrix.needsUpdate = true; inst.instanceColor.needsUpdate = true; shadowDirty = true; moving = true; }
    if (shadowDirty) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; }

    renderer.render(scene, camera);
    if (onLabel) {
      tmp.copy(MAST); world.localToWorld(tmp); tmp.project(camera);
      onLabel((tmp.x * 0.5 + 0.5) * W, (-tmp.y * 0.5 + 0.5) * H);
    }
    if (dead) return;
    if (visible && !document.hidden && (!lite || moving || samples < 40)) raf = requestAnimationFrame(frame);
  }
  let ready = false;
  const wake = () => { if (ready && !dead && !raf && visible && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; wake(); }).observe(host);
  document.addEventListener('visibilitychange', wake);

  await yieldFrame();
  if (renderer.compileAsync) { try { await renderer.compileAsync(scene, camera); } catch { /* compile on first draw */ } }
  ready = true;
  canvas.classList.add('on');
  wake();
  const api = { strike, mode: '3d', refit: () => { resize(); wake(); } };
  return api;
}

// Still version: the same picture in SVG, no motion.
async function mountStill(host, { companies, animate = false }) {
  const wrap = document.createElement('div');
  wrap.className = 'hero-still';
  host.appendChild(wrap);
  const m = await createMap(wrap, { companies, label: false });
  return { strike: (symbols) => m.strike(symbols, { animate: animate && !reduced() }), mode: 'still' };
}
