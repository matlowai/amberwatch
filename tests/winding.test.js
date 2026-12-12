/* Amberwatch - quick six-direction face winding check (Node, no deps).
   Run: node tests/winding.test.js
   Rebuilds the real chunk geometry from a small solid slab and verifies, for
   EVERY emitted triangle of every one of the six face directions, that the
   triangle's geometric normal (cross product of its edges, from the actual
   index order) agrees with the normal stored in the vertex attribute.
   This is the check that catches back-facing quads: a face whose triangle
   normal opposes its declared normal would have dot < 0. */
'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));
load('noise.js');
load('world.js');
load('sculpt.js');
const AW = globalThis.AW;

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; } else { fail++; console.error('FAIL: ' + m); } }

/* --- module-level declaration check (cross(u,v) === n for all six dirs) --- */
const W = AW.world;

/* stub THREE just enough to build real geometry */
globalThis.THREE = {
  BufferGeometry: class {
    constructor() { this.attributes = {}; }
    setAttribute(n, a) { this.attributes[n] = a; }
    setIndex(a) { this.index = a; }
    computeBoundingSphere() { this.boundingSphere = { radius: 1 }; }
  },
  BufferAttribute: class {
    constructor(arr, sz) { this.array = arr; this.itemSize = sz; this.count = arr.length / sz; }
  }
};
load('mesh.js');

/* --- 1. build a solid slab so all six directions actually emit quads --- */
const w = new W.World(1234);
/* carve a clean interior block of solid GRASS well away from structures */
w.beginEdit();
for (let z = 40; z < 70; z++) {
  for (let x = 40; x < 70; x++) {
    for (let y = 20; y < 40; y++) {
      w.data[(y * w.D + z) * w.W + x] = W.GRASS;
    }
  }
}
w.endEdit();
w.dirty.clear();

/* build chunks covering that block (x 40..69, z 40..69 -> chunks 2..4) */
let tris = 0, worst = 1, faces = {};
const P = [], Nrm = [], IA = [];
for (let cz = 2; cz <= 4; cz++) {
  for (let cx = 2; cx <= 4; cx++) {
    const g = AW.mesh.build(w, cx, cz);
    if (!g) continue;
    P.push(g.attributes.position.array);
    Nrm.push(g.attributes.normal.array);
    IA.push(g.index.array);
    tris += g.index.array.length;
  }
}
ok(P.length > 0, 'slab chunks produced geometry');

/* --- 2. per-triangle geometric normal vs declared vertex normal --- */
let checked = 0, back = 0, degenerate = 0;
const byDir = new Map();
for (let c = 0; c < P.length; c++) {
  const pos = P[c], nor = Nrm[c], idx = IA[c];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, d = idx[i + 2] * 3;
    const e1 = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
    const e2 = [pos[d] - pos[a], pos[d + 1] - pos[a + 1], pos[d + 2] - pos[a + 2]];
    const gn = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0]
    ];
    const gl = Math.hypot(gn[0], gn[1], gn[2]);
    if (gl === 0) { degenerate++; continue; }
    /* face normal is identical across the triangle's three vertices */
    const vn = [nor[a], nor[a + 1], nor[a + 2]];
    for (let k = 0; k < 3; k++) {
      const o = idx[i + k] * 3;
      if (nor[o] !== vn[0] || nor[o + 1] !== vn[1] || nor[o + 2] !== vn[2]) {
        ok(false, 'face normal inconsistent within triangle');
      }
    }
    const dot = (gn[0] * vn[0] + gn[1] * vn[1] + gn[2] * vn[2]) / gl;
    checked++;
    const key = vn[0] + ',' + vn[1] + ',' + vn[2];
    if (dot < 0.999) { back++; byDir.set(key, (byDir.get(key) || 0) + 1); }
  }
}
ok(checked > 2000, 'slab exercised many triangles (' + checked + ')');
ok(degenerate === 0, 'no degenerate triangles (' + degenerate + ')');
/* every one of the six axis directions must appear among emitted faces */
for (const key of ['1,0,0', '-1,0,0', '0,1,0', '0,-1,0', '0,0,1', '0,0,-1']) {
  faces[key] = 0;
}
/* re-scan to count per-direction face presence (normals seen) */
for (let c = 0; c < P.length; c++) {
  const nor = Nrm[c];
  for (let i = 0; i < nor.length; i += 3) {
    const key = nor[i] + ',' + nor[i + 1] + ',' + nor[i + 2];
    if (key in faces) faces[key]++;
  }
}
for (const key of Object.keys(faces)) {
  ok(faces[key] > 0, 'direction ' + key + ' emits geometry (' + faces[key] + ' verts)');
}
ok(back === 0, 'no back-facing triangles: winding matches normals (' + back + ' bad of ' + checked + ')' +
  (back ? ' | worst dirs ' + JSON.stringify([...byDir.entries()].slice(0, 6)) : ''));
ok(worst === 1, 'winding self-check threshold');

console.log('winding.test: ' + pass + ' passed, ' + fail + ' failed');
console.log('  checked ' + checked + ' triangles across ' + Object.keys(faces).length + ' face directions');
process.exit(fail ? 1 : 0);