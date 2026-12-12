/* Amberwatch - stage 3 runtime wiring test (Node, stubbed THREE).
   Run: node tests/stage3.test.js
   Verifies, without a browser: every stage-3 module registers on AW and is
   actually invoked by the host, the sky/mountain/water builders produce real
   non-degenerate geometry that renders (frustumCulled disabled so nothing is
   culled to zero draw calls), the water reflector issues a real extra render
   pass and rebuilds its target on resize, and the opening camera is placed
   near the overlook looking AT the citadel with lake + bridge in frame. */
'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));
load('noise.js'); load('world.js'); load('sculpt.js'); load('mesh.js');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; } else { fail++; console.error('FAIL: ' + m); } }

/* ---- minimal THREE stub with real math where the test depends on it ---- */
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new V3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
class Color { constructor(h) { this.hex = h; } }
class M4 { constructor() { this.e = new Array(16).fill(0); } multiply(o) { return this; } copy(o) { return this; } set() { return this; } }
class Obj3D {
  constructor() { this.children = []; this.position = new V3(); this.up = new V3(0, 1, 0); this.visible = true; this.renderOrder = 0; }
  add(o) { this.children.push(o); return this; }
  remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); }
  updateMatrix() { this.mDirty = true; }
  updateMatrixWorld() { this.wDirty = true; }
  getWorldDirection(t) { return (t || new V3()).set(0, 0, -1).normalize(); }
  lookAt() { this.looked = true; }
}
class Geo {
  constructor() { this.attributes = {}; this.calls = (Geo.calls = (Geo.calls || 0) + 1); }
  setAttribute(n, a) { this.attributes[n] = a; }
  setIndex(a) { this.index = a; }
  computeVertexNormals() { this.vertexNormals = true; }
  computeBoundingSphere() {
    const p = this.attributes.position && this.attributes.position.array;
    let r = 0;
    if (p) for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i], p[i + 1], p[i + 2]));
    this.boundingSphere = { radius: r };
  }
  rotateX() { return this; }
  dispose() { this.disposed = true; }
}
class SphereGeo extends Geo {
  constructor(r, w, h) {
    super();
    const n = (w + 1) * (h + 1);
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = Math.cos(i * 0.1) * r; arr[i * 3 + 1] = r * 0.5; arr[i * 3 + 2] = Math.sin(i * 0.1) * r; }
    this.setAttribute('position', new Attr(arr, 3));
  }
}
class PlaneGeo extends Geo {
  constructor(w, h) {
    super();
    const arr = new Float32Array(12);
    arr.set([-w, 0, -h, w, 0, -h, w, 0, h, -w, 0, h]);
    this.setAttribute('position', new Attr(arr, 3));
  }
}
class Attr { constructor(arr, sz) { this.array = arr; this.itemSize = sz; this.count = arr.length / sz; } }
class Mesh extends Obj3D {
  constructor(geo, mat) { super(); this.geometry = geo; this.material = mat; this.isMesh = true; Mesh.drawn++; }
}
Mesh.drawn = 0;
class Cam extends Obj3D {
  constructor(fov = 50) { super(); this.fov = fov; this.aspect = 1; this.near = 0.1; this.far = 1000; }
  updateProjectionMatrix() { this.projUpdates = (this.projUpdates || 0) + 1; }
}
class Mat { constructor(o) { Object.assign(this, o || {}); } }
globalThis.THREE = {
  Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
  Vector3: V3, Color, Matrix4: M4, Object3D: Obj3D, Group: Obj3D,
  BufferGeometry: Geo, BufferAttribute: Attr, Mesh, Scene: Obj3D,
  PerspectiveCamera: class extends Cam {
    constructor(fov) {
      super(fov);
      this.matrixWorldInverse = new M4();
      this.projectionMatrix = new M4();
      this.updateProjectionMatrix = function () { this.projUpdates = (this.projUpdates || 0) + 1; };
      this.updateMatrixWorld = function () { this.wDirty = true; };
    }
  }, OrthographicCamera: Cam,
  ShaderMaterial: Mat, MeshLambertMaterial: Mat, MeshBasicMaterial: Mat,
  PlaneGeometry: PlaneGeo, SphereGeometry: SphereGeo,
  WebGLRenderer: class {
    constructor() {
      this.shadowMap = { enabled: false, type: 0 }; this.renderCount = 0;
      this.domElement = { addEventListener() {}, style: {} };
    }
    setPixelRatio() {} setSize() {} setAnimationLoop() {}
    getRenderTarget() { return null; } setRenderTarget() {}
    clear() {} render() { this.renderCount++; }
    getDrawingBufferSize(t) { return (t || new V3()).set(1920, 1080); }
  },
  DirectionalLight: class extends Obj3D {
    constructor(c) { super(); this.color = c; this.target = new Obj3D(); this.intensity = 1;
      this.shadow = { mapSize: { set() {} }, camera: { updateProjectionMatrix() {} }, bias: 0, normalBias: 0 }; }
  },
  HemisphereLight: class extends Obj3D {},
  WebGLRenderTarget: class {
    constructor(w, h) { this.width = w; this.height = h; this.texture = { name: 'rt' }; this.resizes = 0; }
    setSize(w, h) { this.width = w; this.height = h; this.resizes++; }
  },
  SRGBColorSpace: 'srgb', ACESFilmicToneMapping: 4, PCFSoftShadowMap: 2,
  LinearFilter: 1, RGBAFormat: 1023, UnsignedByteType: 1009,
  BackSide: 1, FrontSide: 0, Fog: class { constructor(c, n, f) { this.color = c; this.near = n; this.far = f; } }
};
globalThis.document = { body: { appendChild() {} } };
globalThis.window = globalThis;
globalThis.window.innerWidth = 1920; globalThis.window.innerHeight = 1080;
globalThis.window.devicePixelRatio = 1;
globalThis.window.addEventListener = function () {};

/* ---- load stage-3 modules + host ---- */
load('sky.js'); load('mountains.js'); load('water.js'); load('main.js');
const AW = globalThis.AW;
const G = AW.game;

ok(!!G, 'host exposes AW.game');
ok(!!AW.sky && !!AW.mountains && !!AW.water, 'sky/mountains/water registered on AW');
ok(!!G.sky && !!G.mountains && !!G.water, 'host actively registered all three dressing modules');

/* ---- sky: real dome geometry, unculled ---- */
const skyMesh = G.sky && G.sky.mesh;
ok(!!skyMesh, 'sky dome mesh built');
ok(skyMesh.frustumCulled === false, 'sky dome not frustum-culled (cannot vanish)');
ok(skyMesh.geometry.attributes.position.count > 100, 'sky dome has geometry');
ok(G.sky.material.uniforms.uSun.value.length() > 0.99, 'sky sun direction normalized');
const tBefore = G.sky.material.uniforms.uTime.value;
G.sky.update(1.5);
ok(G.sky.material.uniforms.uTime.value > tBefore, 'sky time uniform advances');

/* ---- mountains: three layers, actual triangles, unculled ---- */
const layers = (G.mountains && G.mountains.children) || [];
ok(layers.length === 3, 'three mountain layers built (' + layers.length + ')');
let mtris = 0, finite = true;
for (const l of layers) {
  const p = l.geometry.attributes.position.array;
  const c = l.geometry.attributes.color.array;
  mtris += p.length / 3 / 3;
  for (let i = 0; i < p.length; i++) if (!isFinite(p[i])) finite = false;
  for (let i = 0; i < c.length; i++) if (!(c[i] >= 0 && c[i] <= 1.5)) finite = false;
  ok(l.frustumCulled === false, 'mountain layer ' + l.name + ' unculled');
  ok(l.geometry.boundingSphere.radius > 1, 'mountain layer ' + l.name + ' has real extent');
}
ok(mtris > 1000, 'mountains produce real silhouette triangles (' + Math.round(mtris) + ')');
ok(finite, 'mountain positions/colors finite and bounded');
/* layers must sit outside the world so they read as distant backdrop */
const worldR = Math.hypot(G.world.W * G.world.VOX, G.world.D * G.world.VOX) * 0.5;
for (const l of layers) {
  const bs = l.geometry.boundingSphere.radius;
  ok(bs > worldR, 'layer extends beyond the valley (' + Math.round(bs) + ' > ' + Math.round(worldR) + ')');
}

/* ---- water: reflector performs a real second pass + resizes ---- */
const waterApi = G.water || AW.waterResult;
ok(!!waterApi, 'water module returned an API object');
ok(!!waterApi && !!waterApi.reflector, 'water reflector installed');
ok(!!waterApi && !!waterApi.mesh, 'water plane built');
const R = new THREE.WebGLRenderer();
const waterReflector = (waterApi && waterApi.reflector) || (G.water && G.water.reflector);
ok(!!waterReflector, 'water reflector callable');
if (waterReflector) {
  waterReflector.update(R, G.scene, G.camera);
  ok(waterApi.passes === 1, 'reflector issued its reflection pass');
  ok(R.renderCount >= 1, 'reflection actually rendered the scene');
  ok(waterApi.material.uniforms.uRefl.value === waterApi.target.texture, 'shader bound to the reflection target');
  ok(waterApi.target.width > 2 && waterApi.target.height > 2, 'reflection target sized from drawing buffer');
  const beforePasses = waterApi.passes;
  waterReflector.update(R, G.scene, G.camera);
  ok(waterApi.passes === beforePasses + 1, 'reflector runs every frame');
  ok(waterApi.material.uniforms.uTime.value > 0, 'water ripples animate');
  ok(waterApi.mesh.position.y > 0, 'water plane sits above the lake bed (' + waterApi.mesh.position.y.toFixed(2) + 'm)');
}

/* ---- opening camera: near the overlook, looking AT the citadel ---- */
const hl = G.landmarks.headland, sp = G.spawn;
const V = G.world.VOX;
const eye = G.camera.position;
const toCit = Math.hypot(eye.x - hl.x * V, eye.z - hl.z * V);
ok(eye.distanceTo(new V3(hl.x * V, (G.world.WL + 44) * V, hl.z * V)) < 90,
  'camera is a sane poster distance from the citadel (' + eye.distanceTo(new V3(hl.x * V, 0, hl.z * V)).toFixed(1) + 'm horiz)');
ok(toCit > 8 && toCit < 60, 'camera stands between overlook and lake, not inside the citadel (' + toCit.toFixed(1) + 'm)');
const eyeOverlook = Math.hypot(eye.x - sp.x * V, eye.z - sp.z * V);
ok(eyeOverlook < 6, 'opening view is near the overlook (' + eyeOverlook.toFixed(2) + 'm away)');
ok(eye.y > (G.world.WL + 1) * V, 'camera above the waterline');
/* the gaze must actually point at the citadel, not away from it */
const gaze = new V3(hl.x * V - eye.x, (G.world.WL + 44) * V - eye.y, hl.z * V - eye.z).normalize();
const fwd = new V3(); G.camera.getWorldDirection(fwd);
const align = gaze.x * fwd.x + gaze.y * fwd.y + gaze.z * fwd.z;
ok(align > 0.9, 'camera is looking AT the castle (gaze dot ' + align.toFixed(3) + ')');

/* ---- render sanity: scene must not be empty / zero-draw ---- */
let meshes = 0, tris = 0;
G.scene.traverse ? G.scene.traverse(o => { if (o.isMesh) { meshes++; } }) : null;
if (!G.scene.traverse) {
  const walk = o => { for (const c of o.children) { if (c.isMesh) meshes++; walk(c); } };
  walk(G.scene);
}
ok(meshes > 300, 'scene holds the terrain + dressing meshes (' + meshes + ')');
const rcBefore = G.renderer.renderCount;
G.frame(0.016);
ok(G.renderer.renderCount >= rcBefore + 1, 'frame() drives the real renderer');

/* ---- winding contract still enforced in this stage ---- */
const bad = AW.mesh.checkWinding ? AW.mesh.checkWinding() : null;
ok(bad === null || bad.length === 0, 'six-direction winding self-check clean');

console.log('stage3.test: ' + pass + ' passed, ' + fail + ' failed');
console.log('  mountain tris: ' + Math.round(mtris) + ', sky verts: ' + skyMesh.geometry.attributes.position.count +
  ', water y: ' + G.water.mesh.position.y.toFixed(2) + ', chunks: ' + G.stats().chunks);
process.exit(fail ? 1 : 0);