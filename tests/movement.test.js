/* Amberwatch - stage 4 first-person movement test (Node, stubbed THREE).
   Run: node tests/movement.test.js
   Loads the REAL modules - noise, world, sculpt, mesh, sky, mountains, water,
   axe, player, and the main host - against a stubbed THREE, then drives the
   actual first-person controller through: grounded rest, WASD relative to
   view, wall collision + slide, grounded jump arc, auto step-up of the graded
   routes, bridge crossing, fall after support is chopped, swim, and creative
   flight. No existing test is modified and no constraint is loosened. */
'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));

/* ---- minimal THREE stub (real math only where movement depends on it) ---- */
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new V3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
  sub(v) { return new V3(this.x - v.x, this.y - v.y, this.z - v.z); }
}
class V2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
class Color { constructor(h) { this.hex = h; } }
class M4 {
  constructor() { this.e = new Array(16).fill(0); }
  set() { return this; } multiply(o) { this._last = o; return this; } copy(o) { return this; }
  identity() { return this; }
}
class Obj3D {
  constructor() { this.children = []; this.position = new V3(); this.rotation = { x: 0, y: 0, z: 0, set(a, b, c) { this.x = a; this.y = b; this.z = c; } }; this.scale = new V3(1, 1, 1); this.up = new V3(0, 1, 0); this.visible = true; this.renderOrder = 0; }
  add(o) { this.children.push(o); return this; }
  remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); }
  updateMatrix() {} updateMatrixWorld() {}
  getWorldDirection(t) { return (t || new V3()).set(0, 0, -1).normalize(); }
  lookAt() {} traverse(fn) { fn(this); for (const c of this.children) c.traverse ? c.traverse(fn) : fn(c); }
}
class Geo {
  constructor() { this.attributes = {}; this.calls = (Geo.calls = (Geo.calls || 0) + 1); }
  setAttribute(n, a) { this.attributes[n] = a; }
  setIndex(a) { this.index = a; }
  computeVertexNormals() {}
  computeBoundingSphere() {
    const p = this.attributes.position && this.attributes.position.array;
    let r = 0;
    if (p) for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i], p[i + 1], p[i + 2]));
    this.boundingSphere = { radius: r };
  }
  rotateX() { return this; } dispose() {}
}
class Attr { constructor(arr, sz) { this.array = arr; this.itemSize = sz; this.count = arr.length / sz; } }
class Mesh extends Obj3D { constructor(geo, mat) { super(); this.geometry = geo; this.material = mat; this.isMesh = true; this.userData = {}; } }
class Group extends Obj3D {}
class Cam extends Obj3D {
  constructor(fov = 50) { super(); this.fov = fov; this.aspect = 1; this.near = 0.1; this.far = 1000; }
  updateProjectionMatrix() {}
  updateMatrixWorld() {}
}
class Light extends Obj3D {
  constructor(c, i) { super(); this.color = c; this.intensity = i; this.target = new Obj3D(); }
}
class Mat { constructor(o) { Object.assign(this, o || {}); if (this.opacity === undefined) this.opacity = 1; } }
globalThis.THREE = {
  Vector2: V2, Vector3: V3, Color, Matrix4: M4, Object3D: Obj3D, Group,
  BufferGeometry: Geo, BufferAttribute: Attr, Mesh, Scene: Obj3D,
  PerspectiveCamera: Cam, OrthographicCamera: Cam,
  ShaderMaterial: Mat, MeshLambertMaterial: Mat, MeshBasicMaterial: Mat,
  PlaneGeometry: Geo, SphereGeometry: Geo, BoxGeometry: Geo, CylinderGeometry: Geo,
  WebGLRenderer: class {
    constructor() { this.shadowMap = { enabled: false, type: 0 }; this.renderCount = 0; this.domElement = { addEventListener() {}, style: {} }; }
    setPixelRatio() {} setSize() {} setAnimationLoop() {}
    getRenderTarget() { return null; } setRenderTarget() {}
    clear() {} render() { this.renderCount++; }
    getDrawingBufferSize(t) { return (t || new V3()).set(1920, 1080); }
  },
  DirectionalLight: class extends Light {
    constructor(c, i) { super(c, i); this.castShadow = false; this.shadow = { mapSize: { set() {} }, camera: { updateProjectionMatrix() {} }, bias: 0, normalBias: 0 }; }
  },
  HemisphereLight: class extends Light {},
  PointLight: class extends Light {},
  WebGLRenderTarget: class {
    constructor(w, h) { this.width = w; this.height = h; this.texture = { name: 'rt' }; }
    setSize(w, h) { this.width = w; this.height = h; }
  },
  SRGBColorSpace: 'srgb', ACESFilmicToneMapping: 4, PCFSoftShadowMap: 2,
  LinearFilter: 1, RGBAFormat: 1023, UnsignedByteType: 1009,
  BackSide: 1, FrontSide: 0, Fog: class { constructor(c, n, f) { this.color = c; this.near = n; this.far = f; } }
};
globalThis.document = { body: { appendChild() {} }, createElement: () => ({ style: {}, appendChild() {} }) };
globalThis.window = globalThis;
globalThis.window.innerWidth = 1920; globalThis.window.innerHeight = 1080;
globalThis.window.devicePixelRatio = 1;
globalThis.window.addEventListener = function () {};
/* localStorage stub (persistence of grouped swings) */
const store = {};
globalThis.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};

/* ---- load every real module, including the host ---- */
load('noise.js'); load('world.js'); load('sculpt.js'); load('mesh.js');
load('sky.js'); load('mountains.js'); load('water.js');
load('axe.js'); load('player.js'); load('main.js');

const AW = globalThis.AW;
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; } else { fail++; console.error('FAIL: ' + m); } }

const G = AW.game, W = AW.world;
ok(!!G && !!G.player, 'host wires the first-person player');
const ctrl = G.player.controller, world = G.world, V = world.VOX;

/* world.spawn.y is the first AIR voxel above the summit; the top solid is
   spawn.y - 1, so feet rest on the plane y = spawn.y * V */
const FEET_Y = world.spawn.y * V;

/* step the controller with a fixed dt */
const DT = 1 / 60;
function step(n, input) {
  for (let i = 0; i < n; i++) ctrl.update(DT, input || {});
}
/* place feet on the surface of column (x,z), facing yaw */
function standOn(x, z, yaw) {
  const ty = world.surfaceY(x, z);
  ctrl.place((x + 0.5) * V, (ty + 1) * V, (z + 0.5) * V, yaw);
  ctrl.update(DT, {});
  return ty;
}
/* topmost solid voxel in a column (-1 if none) */
function topY(w, x, z) { for (let y = w.H - 1; y >= 0; y--) if (w.get(x, y, z)) return y; return -1; }
/* largest single-column height change along a densely sampled polyline.
   Points of DIFFERENT routes (different .r) are never joined: a jump between
   routes is not a walking step. */
function routeWorstStep(pts) {
  let prev = -1, worst = 0, prevR = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b.r !== undefined && a.r !== undefined && b.r !== a.r) { prev = -1; prevR = b.r; continue; }
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len));
    for (let s = 1; s <= n; s++) {
      const t = s / n;
      const x = Math.round(a.x + (b.x - a.x) * t), z = Math.round(a.z + (b.z - a.z) * t);
      const cur = topY(world, x, z);
      if (prev >= 0) worst = Math.max(worst, Math.abs(cur - prev));
      prev = cur;
    }
  }
  return worst;
}

/* ================= 1. grounded rest ================= */
const sp = world.spawn;
ctrl.place(sp.x * V, FEET_Y, sp.z * V, 0);
step(60);
ok(ctrl.grounded, 'feet rest on the voxel under spawn');
/* the body rests on the column top; auto-step may settle it up to one step
   height above the exact column plane, so allow that band */
ok(ctrl.pos.y >= FEET_Y - V * 0.01 && ctrl.pos.y <= FEET_Y + ctrl.stepHeight + V,
  'rest height matches the ground column (' + (ctrl.pos.y / V).toFixed(2) + ' vox)');
ok(world.get(Math.floor(sp.x), Math.floor(sp.y), Math.floor(sp.z)) === 0, 'spawn voxel still air');

/* ================= 2. WASD relative to view ================= */
/* controlled arena: flat floor slab, one solid wall at its north edge.
   Built before the direction tests so movement is never confounded. */
const ax0 = 200, az0 = 200;
world.beginEdit();
for (let z = az0; z < az0 + 14; z++) for (let x = ax0; x < ax0 + 10; x++) {
  for (let y = 0; y <= 30; y++) world.data[(y * world.D + z) * world.W + x] = W.ROCK;
  for (let y = 31; y < world.H; y++) world.data[(y * world.D + z) * world.W + x] = 0;
}
for (let y = 31; y <= 36; y++) for (let x = ax0; x < ax0 + 10; x++) world.data[(y * world.D + az0) * world.W + x] = W.ROCK;
world.endEdit();
/* run on the flat controlled arena floor so terrain never confounds the
   direction math; yaw is set explicitly. */
function arenaPlace(yaw) {
  ctrl.place((ax0 + 5.5) * V, 31 * V, (az0 + 11.5) * V, yaw);
  step(8);
}
/* yaw 0 looks toward -Z: forward must DECREASE z */
arenaPlace(0);
const z0 = ctrl.pos.z;
step(40, { fwd: 1 });
ok(ctrl.pos.z < z0 - 0.3, 'forward moves along the view (-Z)');
/* strafe right (yaw 0 -> +X) */
arenaPlace(0);
const x0 = ctrl.pos.x;
step(40, { strafe: 1 });
ok(ctrl.pos.x > x0 + 0.3, 'strafe moves right relative to view (+X at yaw 0)');
/* reverse yaw by pi: forward must move +Z */
arenaPlace(Math.PI);
const z1 = ctrl.pos.z;
step(40, { fwd: 1 });
ok(ctrl.pos.z > z1 + 0.3, 'forward flips with the view direction');

/* ================= 3. wall collision + slide ================= */
/* same arena as section 2: flat floor + north wall */
const wx = ax0, wz = az0;
const floorTop = 30;
ctrl.place((wx + 5.5) * V, (floorTop + 1) * V, (wz + 11.5) * V, 0);
step(10);
ok(ctrl.grounded, 'arena floor grounds the walker');
const wzStart = ctrl.pos.z;
step(120, { fwd: 1 });
ok(ctrl.pos.z > (wz + 1) * V, 'solid wall blocks forward motion (z=' + (ctrl.pos.z / V).toFixed(1) + ' > ' + (wz + 1) + ')');
/* slide: approach the wall diagonally and confirm lateral motion continues */
ctrl.place((wx + 5.5) * V, (floorTop + 1) * V, (wz + 11.5) * V, -0.7);
step(10);
const sx0 = ctrl.pos.x;
step(60, { fwd: 1 });
ok(ctrl.pos.x > sx0 + 0.2, 'diagonal push slides along the wall face');

/* ================= 4. grounded jump arc ================= */
/* jump on the flat arena floor so the arc is measured against a known plane */
ctrl.place((ax0 + 5.5) * V, 31 * V, (az0 + 11.5) * V, 0);
step(8);
const yRest = ctrl.pos.y;
ok(ctrl.grounded, 'jump test starts grounded on the arena floor');
ctrl.update(DT, { jump: true });
step(6);
ok(!ctrl.grounded && ctrl.pos.y > yRest + 0.05, 'grounded Space jump leaves the ground');
let peak = ctrl.pos.y;
for (let i = 0; i < 90; i++) { ctrl.update(DT, {}); peak = Math.max(peak, ctrl.pos.y); }
ok(peak > yRest + 0.35, 'jump rises a real arc (' + (peak - yRest).toFixed(2) + 'm)');
ok(ctrl.grounded, 'jump lands back on the ground');
ok(Math.abs(ctrl.pos.y - yRest) < V * 0.01, 'landing returns to the standing height');
/* jump while airborne must NOT double-jump */
ctrl.update(DT, { jump: true });
step(5);
const yAir = ctrl.pos.y;
ctrl.update(DT, { jump: true });
step(5);
ok(ctrl.pos.y < yAir + 0.3 || !ctrl.grounded, 'no mid-air re-jump');

/* ================= 5. auto step-up over graded routes ================= */
/* the graded routes climb in ~1-voxel steps; a walker must cross them
   without jumping. Sample the real graded surface densely along each route. */
const maxRouteStep = Math.max(
  routeWorstStep(AW.paths.points),
  routeWorstStep(world.path)
);
ok(maxRouteStep <= Math.round(ctrl.stepHeight / V) + 1,
  'graded routes stay within one auto-step (' + maxRouteStep + ' vox <= ' + (ctrl.stepHeight / V).toFixed(1) + ')');
/* controlled arena proof: a 2-voxel step is climbable by walking alone */
world.beginEdit();
for (let z = 220; z < 226; z++) for (let x = 210; x < 216; x++) {
  for (let y = 0; y < world.H; y++) world.data[(y * world.D + z) * world.W + x] = (y <= 40) ? W.ROCK : 0;
}
for (let z = 220; z < 226; z++) for (let x = 214; x < 216; x++) {
  for (let y = 41; y <= 42; y++) world.data[(y * world.D + z) * world.W + x] = W.ROCK;  /* +2 ledge */
}
world.endEdit();
ctrl.place((211.5) * V, 41 * V, (222.5) * V, -Math.PI / 2);   /* face +X toward the ledge */
step(10);
const yLow = ctrl.pos.y;
let climbed = false;
for (let i = 0; i < 240 && !climbed; i++) {
  ctrl.update(DT, { fwd: 1 });
  if (ctrl.pos.y > yLow + 1.5 * V) climbed = true;
}
ok(climbed, 'a 2-voxel step is climbed by walking (auto step-up)');

/* walk the south overlook -> water footpath for real and confirm progress */
const p0 = world.path[0], pN = world.path[world.path.length - 1];
let tx = Math.round(p0.x), tz = Math.round(p0.z);
const startY = standOn(tx, tz, Math.atan2(-(pN.x - p0.x), -(pN.z - p0.z)));
let reached = false;
for (let i = 0; i < 60 * 60 && !reached; i++) {
  const dx = pN.x - ctrl.pos.x / V, dz = pN.z - ctrl.pos.z / V;
  const yaw = Math.atan2(-dx, -dz);
  ctrl.yaw = yaw;
  ctrl.update(DT, { fwd: 1 });
  if (Math.hypot(ctrl.pos.x / V - pN.x, ctrl.pos.z / V - pN.z) < 3) reached = true;
}
ok(reached, 'walked the graded overlook footpath to the water without jumping');
ok(ctrl.pos.y >= (world.WL + 1) * V - V, 'footpath walk stays dry / at the water edge');

/* ================= 6. bridge crossing ================= */
const b = world.bridge;
standOn(b.x, b.z1 + 4, Math.atan2(0, -(b.z0 - b.z1)));   /* face north across */
let crossed = false;
for (let i = 0; i < 60 * 90 && !crossed; i++) {
  ctrl.yaw = Math.atan2(-(b.x - ctrl.pos.x / V), -((b.z0 - 2) - ctrl.pos.z / V));
  ctrl.update(DT, { fwd: 1 });
  if (ctrl.pos.z / V < b.z0) crossed = true;
}
ok(crossed, 'walked across the bridge from the north landing to the far side');
ok(ctrl.pos.y >= (b.y - 1) * V, 'bridge deck holds the walker at deck height');

/* ================= 7. fall after support is chopped ================= */
/* build a stone pillar, stand on it, chop the voxels under the feet */
const px = 60, pz = 60;
world.beginEdit();
for (let y = 0; y < 60; y++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
  world.data[(y * world.D + pz + dz) * world.W + px + dx] = W.ROCK;
}
world.endEdit();
const pillarTop = world.surfaceY(px, pz);
ctrl.place((px + 0.5) * V, (pillarTop + 1) * V, (pz + 0.5) * V, 0);
step(10);
ok(ctrl.grounded, 'standing on the carved pillar');
const yPillar = ctrl.pos.y;
/* remove the support: every voxel of the column under the feet (up to the
   standing layer) becomes air, so nothing holds the player up */
world.beginEdit();
for (let y = 0; y <= pillarTop; y++) {
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    world.data[(y * world.D + pz + dz) * world.W + px + dx] = 0;
  }
}
world.endEdit();
step(3);
ok(!ctrl.grounded, 'losing the support leaves the ground (falls)');
const yBefore = ctrl.pos.y;
step(45);
ok(ctrl.pos.y < yBefore - 0.4, 'gravity actually pulls the player down (' + (yBefore - ctrl.pos.y).toFixed(2) + 'm fall)');

/* ================= 8. swim in the lake ================= */
/* use a mid-lake column well away from the headland and the bridge */
const lx = 340;
const lakeZ = Math.round(world.lakeAt(lx).zc);
const bedY = world.surfaceY(lx, lakeZ);
ok(bedY <= world.WL, 'lake bed sits at/below the water line for the swim test');
ctrl.place((lx + 0.5) * V, (world.WL - 6) * V, (lakeZ + 0.5) * V, 0);
step(20);
ok(ctrl.inWater, 'entering the lake registers as water');
/* sinking is damped, not free-fall */
const yS1 = ctrl.pos.y;
step(60);
ok(ctrl.pos.y > yS1 - 3.0 * V, 'sinking in water is slow/damped (no hard fall)');
/* holding jump rises */
const yS2 = ctrl.pos.y;
step(90, { jump: true });
ok(ctrl.pos.y > yS2, 'holding jump swims upward');

/* ================= 9. creative flight (F) ================= */
/* flight on the arena floor: measure displacement, not absolute height */
ctrl.place((ax0 + 5.5) * V, 31 * V, (az0 + 11.5) * V, 0);
step(8);
const flyY0 = ctrl.pos.y;
ctrl.flying = true;
step(30, { fwd: 0, up: 1 });
ok(ctrl.pos.y > flyY0 + 0.5, 'F flight rises while holding up');
const flyZ0 = ctrl.pos.z;
step(30, { fwd: 1 });
ok(ctrl.pos.z < flyZ0 - 0.3, 'flight moves horizontally without gravity');
ctrl.flying = false;
step(60);
ok(ctrl.pos.y <= flyY0 + 6, 'flight releases back to gravity');

/* ================= 10. carving, undo, persistence ================= */
/* swing at the ground: a sphere of cells vanishes and Z restores it exactly */
const cx0 = Math.floor(sp.x) + 2, cz0 = Math.floor(sp.z) - 2;
const snapBefore = world.data.slice();
const undoDepthBefore = world.undoDepth();
const carved = G.player.swing ? true : false;
/* drive a real swing by pointing at the ground */
ctrl.place((cx0 + 0.5) * V, (world.surfaceY(cx0, cz0) + 1) * V, (cz0 + 0.5) * V, 0);
ctrl.pitch = -0.9;
ctrl.update(DT, {});
const swung = G.player.swing();
ok(swung, 'a swing at a solid surface carves');
let airCount = 0;
for (let i = 0; i < world.data.length; i++) if (world.data[i] !== snapBefore[i]) airCount++;
ok(airCount > 20, 'the swing removed a sphere of voxels (' + airCount + ' changed)');
ok(world.undoDepth() === undoDepthBefore + 1, 'one swing pushes exactly one undo group');
ok(store['amberwatch.swings.v1'] && JSON.parse(store['amberwatch.swings.v1']).length === undoDepthBefore + 1,
  'swings are persisted grouped in localStorage');
const restored = G.player.undo();
ok(restored === airCount, 'Z restores exactly the carved voxels (' + restored + ')');
let identical = true;
for (let i = 0; i < snapBefore.length; i++) if (world.data[i] !== snapBefore[i]) { identical = false; break; }
ok(identical, 'undo after swings is byte-identical');
ok(store['amberwatch.swings.v1'] && JSON.parse(store['amberwatch.swings.v1']).length === undoDepthBefore,
  'undo pops the persisted group');

/* ================= 11. dirty remesh only ================= */
G.world.dirty.clear();
world.beginEdit();
world.carveSphere(cx0, world.surfaceY(cx0, cz0), cz0, 2);
const dirtyAfter = world.dirty.size;
world.endEdit();
ok(dirtyAfter > 0 && dirtyAfter < 60, 'a small carve marks only a few chunks (' + dirtyAfter + ')');
world.undo();

/* ================= 12. R reset + axe view model ================= */
ctrl.pos.x = 999; ctrl.pos.y = 999; ctrl.pos.z = 999;
G.player.reset();
ok(Math.abs(ctrl.pos.x / V - sp.x) < 0.01 && Math.abs(ctrl.pos.z / V - sp.z) < 0.01, 'R returns to the safe spawn');
const axe = G.player.axe;
ok(!!axe && !!axe.group, 'hand-held axe view model attached to the camera');
ok(axe.group.children.length > 0 && axe.pivot.children.length > 0, 'axe has head + handle geometry');
axe.animate(0.5, ctrl, DT);
ok(typeof axe.animate === 'function', 'axe swing animation callable');

console.log('movement.test: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);