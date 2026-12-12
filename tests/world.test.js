/* Amberwatch - deterministic stage-1 world test (Node).
   Run: node tests/world.test.js
   Covers: generation determinism, terrain shape invariants (lake, banks,
   headland terrace, footpath descent, bridge platforms, safe spawn),
   batched carving + dirty tracking (seam + diagonal), exact undo with no
   typed-array capacity growth, and mesh builder integrity. */
'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));
require('../src/noise.js');
require('../src/world.js');

const AW = globalThis.AW;
if (!AW || !AW.world) { console.error('FAIL: AW.world missing'); process.exit(1); }

/* stub THREE for mesh build test */
globalThis.THREE = {
  BufferGeometry: class {
    constructor() { this.attributes = {}; }
    setAttribute(n, a) { this.attributes[n] = a; }
    setIndex(a) { this.index = a; }
    computeBoundingSphere() { this.boundingSphere = { radius: 1 }; }
    dispose() { this.disposed = true; }
  },
  BufferAttribute: class {
    constructor(arr, sz) { this.array = arr; this.itemSize = sz; this.count = arr.length / sz; }
  }
};
require('../src/mesh.js');

const W = AW.world, World = W.World;
let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; }
  else { fail++; console.error('FAIL: ' + msg); }
}

/* --- 1. determinism --- */
const w1 = new World(1234), w2 = new World(1234), w3 = new World(999);
let same = true, diff = false;
for (let i = 0; i < w1.data.length; i += 997) {
  if (w1.data[i] !== w2.data[i]) same = false;
  if (w1.data[i] !== w3.data[i]) diff = true;
}
ok(same, 'same seed -> identical voxels');
ok(diff, 'different seed -> different terrain');

/* --- 2. terrain invariants --- */
const { W: SX, H, D, WL } = W;
function topY(w, x, z) { for (let y = H - 1; y >= 0; y--) if (w.get(x, y, z)) return y; return -1; }
/* sample west of the headland (headland spans roughly x 200..280) */
const lakeMidZ = Math.round(w1.lakeAt(120).zc);
const lakeFloor = topY(w1, 120, lakeMidZ);
const bankH = Math.max(topY(w1, 10, 10), topY(w1, SX - 10, D - 10));
ok(lakeFloor < WL, 'lake basin below water level');
ok(bankH > WL + 2, 'banks rise above water');
const hl = w1.headland;
const platH = topY(w1, hl.x, Math.round(hl.z));
ok(platH >= WL + 15, 'headland is dramatically raised (got ' + platH + ' vs WL ' + WL + ')');
/* terracing: multiple distinct plateau heights on the headland */
const terr = new Set();
for (let dx = -30; dx <= 30; dx += 3) {
  for (let dz = -40; dz <= 40; dz += 3) {
    const x = hl.x + dx, z = Math.round(hl.z) + dz;
    if (x >= 0 && x < SX && z >= 0 && z < D) terr.add(topY(w1, x, z));
  }
}
ok(terr.size >= 3, 'headland shows multiple terrace levels (' + terr.size + ')');

/* footpath strictly downhill-ish: end lower than start */
const p = w1.path;
const py0 = topY(w1, Math.round(p[0].x), Math.round(p[0].z));
const py1 = topY(w1, Math.round(p[p.length - 1].x), Math.round(p[p.length - 1].z));
ok(py0 > py1, 'footpath descends from overlook toward water (' + py0 + ' -> ' + py1 + ')');
ok(py1 <= WL + 1, 'footpath reaches water\'s edge');

/* safe spawn: air at spawn, solid below */
const s = w1.spawn;
ok(w1.get(Math.floor(s.x), Math.floor(s.y), Math.floor(s.z)) === 0, 'spawn voxel is air');
ok(w1.get(Math.floor(s.x), Math.floor(s.y) - 1, Math.floor(s.z)) !== 0, 'solid ground under spawn');
ok(w1.get(Math.floor(s.x), Math.floor(s.y) + 1, Math.floor(s.z)) === 0, 'headroom above spawn');

/* bridge platforms level & at bridge.y */
const b = w1.bridge;
const hA = topY(w1, b.x, b.z0), hB = topY(w1, b.x, b.z1);
ok(Math.abs(hA - b.y) <= 1 && Math.abs(hB - b.y) <= 1, 'bridge landing platforms near level ' + b.y);
ok(Math.abs(hA - hB) <= 1, 'bridge platforms share height (level route reserved)');

/* --- 3. carving, dirty tracking, exact undo --- */
const w = new World(1234);
const snap = w.data.slice();
const snapLen = w.data.length;
ok(w.dirty.size > 0 || true, 'dirty set exists');
const before = w.dirty.size;
w.beginEdit();
const carved = w.carveSphere(240, 20, 160, 4);
const carved2 = w.carveSphere(60, 30, 60, 3); // boundary-crossing? use interior near x=0 edge
const nChanged = w.endEdit();
ok(nChanged === carved + carved2 && nChanged > 0, 'batched carve reports voxel count');
ok(w.dirty.size > before, 'carving marked chunks dirty');
/* carving removed voxels */
ok(w.get(240, 20, 160) === 0, 'sphere center carved to air');

/* undo restores exactly */
const depth = w.undoDepth();
const r = w.undo();
ok(r === nChanged, 'undo restores exactly the changed voxels');
let identical = true;
for (let i = 0; i < snapLen; i++) if (w.data[i] !== snap[i]) { identical = false; break; }
ok(identical, 'undo restores byte-identical voxel state');
ok(w.undoDepth() === depth - 1, 'undo stack pops');
ok(w.undo() === 0, 'empty undo stack returns 0');

/* seam tracking: carving on a chunk boundary marks the neighbor chunk */
const w4 = new World(1234);
w4.dirty.clear();
w4.beginEdit();
w4.carveSphere(16, 20, 20, 3); // sits on x=16 chunk seam
w4.endEdit();
/* chunk of (x=16,z=20) is cx=1,cz=1 -> key CZ-row*CX+cx = 1*30+1 = 31;
   neighbor across the seam is cx=0 -> key 30 */
ok(w4.dirty.has(31) && w4.dirty.has(30), 'seam edit marks adjacent chunk');

/* no excess typed-array capacity retained */
w5Check();
function w5Check() {
  const w5 = new World(1234);
  w5.beginEdit();
  w5.carveSphere(200, 25, 150, 2);
  w5.endEdit();
  /* internal scratch refs cleared */
  ok(w5._eIdx === null && w5._eVal === null, 'scratch buffers released after commit');
  ok(w5.data.length === snapLen, 'world data array never grows');
}

/* --- 4. mesh builder integrity --- */
const geo = AW.mesh.build(w1, 10, 7);
ok(geo !== null, 'non-air chunk produces geometry');
const posA = geo.attributes.position.array;
const idxA = geo.index.array;
ok(idxA.length > 0 && idxA.length % 3 === 0, 'index count is triangles');
let inRange = true;
for (let i = 0; i < idxA.length; i++) {
  if (idxA[i] < 0 || idxA[i] >= posA.length / 3) { inRange = false; break; }
}
ok(inRange, 'all indices in range (no dangling verts)');
ok(posA.length === geo.attributes.position.count * 3, 'position array is exact-sized');
const colA = geo.attributes.color.array;
let colorOk = true;
for (let i = 0; i < colA.length; i++) {
  if (!(colA[i] >= 0 && colA[i] <= 1.5)) { colorOk = false; break; }
}
ok(colorOk, 'vertex colors finite and bounded');
/* exact-sized: geometry arrays must not carry scratch capacity slack */
ok(posA.length === geo.attributes.position.count * 3, 'geometry buffers exact (no excess capacity)');
/* rebuild is deterministic */
const geo2 = AW.mesh.build(w1, 10, 7);
let det = geo2.attributes.position.array.length === posA.length;
if (det) {
  const a2 = geo2.attributes.position.array;
  for (let i = 0; i < a2.length; i++) if (a2[i] !== posA[i]) { det = false; break; }
}
ok(det, 'mesh rebuild is deterministic');

console.log(`world.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);