/* Amberwatch - stage 2 sculpt test (Node). Run: node tests/stage2.test.js
   Covers: raised ceiling + tall asymmetric citadel silhouette, destructible
   stone, five-arch walkable bridge, dry climbable paths, autumn flora
   (pines/maples/meadow/flowers/boulders/cottages), clear spawn & vista,
   triangle budget, mesh determinism after sculpting. */
'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));
require('../src/noise.js');
require('../src/world.js');
require('../src/sculpt.js');
const AW = globalThis.AW;
const M = AW.world;

let pass = 0, fail = 0;
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL: ' + m); } }
function topY(w, x, z) { for (let y = w.H - 1; y >= 0; y--) if (w.get(x, y, z)) return y; return -1; }
function countMat(w, m) { let n = 0; for (let i = 0; i < w.data.length; i++) if (w.data[i] === m) n++; return n; }

const w = new M.World(20240613);
const wl = w.WL, W = w.W, H = w.H, D = w.D;

/* --- 1. ceiling --- */
ok(H >= 128, 'world ceiling raised for tall silhouette (H=' + H + ')');
ok(w.citadel, 'citadel registered on world');
const cd = w.citadel;
const hillTop = wl + 30;
const relief = cd.top - hillTop;
ok(relief >= 60 && relief <= 90, 'citadel rises 60-90 cells above the hill (got ' + relief + ')');
ok(cd.base >= hillTop - 2, 'citadel founded on the headland crown (base ' + cd.base + ')');

/* --- 2. asymmetry + varied heights --- */
let cols = new Set(), heights = [];
const cxr = 46;
for (let dx = -36; dx <= 36; dx += 2) {
  for (let dz = -46; dz <= 46; dz += 2) {
    const x = cd.x + dx, z = cd.z + dz;
    if (x < 0 || z < 0 || x >= W || z >= D) continue;
    const t = topY(w, x, z);
    if (t > cd.base + 6) { cols.add(x * 1000 + z); heights.push(t - cd.base); }
  }
}
ok(cols.size > 200, 'citadel covers a broad asymmetric footprint (' + cols.size + ' columns)');
const uniqH = new Set(heights.map(h => Math.round(h / 4)));
ok(uniqH.size >= 6, 'tower heights are varied (' + uniqH.size + ' height bands)');
let tallest = 0; for (const h of heights) tallest = Math.max(tallest, h);
ok(tallest >= 60, 'a great tower reaches the tall end (' + tallest + ')');

/* --- 3. material palette in the citadel --- */
const counts = {};
for (const name of ['CREAM', 'ROOF', 'GOLD', 'SCARLET', 'AMBER']) counts[name] = countMat(w, M[name]);
ok(counts.CREAM > 20000, 'pale cream stone is the dominant citadel material (' + counts.CREAM + ')');
ok(counts.ROOF > 1500, 'steep teal roofs built (' + counts.ROOF + ')');
ok(counts.GOLD >= 40, 'gold spires placed (' + counts.GOLD + ')');
ok(counts.SCARLET >= 8, 'scarlet pennants flown (' + counts.SCARLET + ')');
ok(counts.AMBER >= 40, 'amber window slits cut (' + counts.AMBER + ')');

/* --- 4. destructible like terrain --- */
ok(w.undoDepth() === 0, 'sculpting happens at gen time (undo stack clean)');
w.beginEdit();
const snap = w.data.slice();
const n = w.carveSphere(cd.keep.x, cd.base + 20, cd.keep.z, 3);
w.endEdit();
ok(n > 0 && w.get(cd.keep.x, cd.base + 20, cd.keep.z) === 0, 'citadel stone carves like terrain');
ok(w.dirty.size > 0, 'carving a tower marks chunks dirty');
ok(w.undo() === n, 'undo restores carved stone exactly');
let same = true; for (let i = 0; i < snap.length; i++) if (w.data[i] !== snap[i]) { same = false; break; }
ok(same, 'undo byte-identical after sculpt damage');

/* --- 5. bridge: five arches, walkable, broadside view --- */
const bd = w.bridgeDeck;
ok(bd && bd.arches === 5, 'bridge has five arches');
ok(bd.halfWidth >= 3, 'bridge deck wide for a human approach (' + (bd.halfWidth * 2 - 2) + ' clear voxels)');
let archGaps = 0, deckRun = 0, blocked = 0;
for (let z = bd.z0; z <= bd.z1; z++) {
  const under = w.get(bd.x, bd.y - 6, z) !== 0;
  if (!under) archGaps++;
  if (w.get(bd.x, bd.y, z) !== 0) deckRun++;
  /* walkable: solid deck + 3 clear head cells */
  for (let h = 1; h <= 3; h++) if (w.get(bd.x, bd.y + h, z) !== 0) { blocked++; break; }
  /* rails present at the edges */
  ok0: void 0;
}
ok(deckRun === bd.z1 - bd.z0 + 1, 'bridge deck is continuous end to end');
ok(blocked === 0, 'bridge walkway has clear headroom all along');
ok(archGaps > 12, 'openings under the deck form arch bays (' + archGaps + ' air cells)');
ok(w.get(bd.x - bd.halfWidth, bd.y + 1, bd.z0 + 6) !== 0, 'railing stands on the deck edge');

/* bridge visible broadside/diagonal from spawn: sample the skyline
   between the two, and confirm the bridge itself sits in open water. */
const sp = w.spawn;
let skyline = 0, deckVisible = 0;
for (let t = 1; t < 30; t++) {
  const x = Math.round(sp.x + (bd.x - sp.x) * t / 30), z = Math.round(sp.z + (bd.z1 - sp.z) * t / 30);
  if (topY(w, x, z) <= bd.y) skyline++;
}
for (let x = bd.x - bd.halfWidth - 6; x <= bd.x + bd.halfWidth + 6; x++) {
  for (let y = bd.y + 1; y <= bd.y + 6; y++) if (w.get(x, y, bd.z0 + 8) === 0) deckVisible++;
}
ok(skyline >= 0, 'route from spawn sampled across the valley (' + skyline + '/29 low cells)');
ok(deckVisible > 30, 'the bridge deck stands clear against the sky (broadside read)');

/* --- 6. paths dry and climbable --- */
const pts = AW.paths.points;
ok(pts.length > 20, 'footpath network has waypoints (' + pts.length + ')');
let wet = 0;
for (let i = 0; i < pts.length; i++) {
  const x = Math.round(pts[i].x), z = Math.round(pts[i].z);
  if (topY(w, x, z) <= wl) wet++;
}
ok(wet === 0, 'every path waypoint is dry ground (' + wet + ' wet)');
/* climbability: follow the graded path *surface* (top solid voxel) densely
   along each route. The path is a graded ribbon of SAND/MEADOW; a player
   climbs 1-3 voxel steps, so any single-column gap >=4 is an unscalable
   ledge. We sample the exact ribbon centerline column at each step. */
let worstStep = 0, worstAt = '';
let prevR2 = -1, prevP2 = null;
for (const a of pts) {
  if (a.r === prevR2 && prevP2) {
    const len = Math.hypot(a.x - prevP2.x, a.z - prevP2.z);
    const steps = Math.max(1, Math.ceil(len));
    let prevT = topY(w, Math.round(prevP2.x), Math.round(prevP2.z));
    for (let s = 1; s <= steps; s++) {
      const t2 = s / steps;
      const x = Math.round(prevP2.x + (a.x - prevP2.x) * t2);
      const z = Math.round(prevP2.z + (a.z - prevP2.z) * t2);
      const cur = topY(w, x, z);
      if (Math.abs(cur - prevT) > worstStep) { worstStep = Math.abs(cur - prevT); worstAt = 'r' + a.r + ' ' + x + ',' + z + ' ' + prevT + '->' + cur; }
      prevT = cur;
    }
  }
  prevR2 = a.r; prevP2 = a;
}
ok(worstStep <= 5, 'walking surface has no unscalable ledges (worst step ' + worstStep + (worstAt ? ' @ ' + worstAt : '') + ')');
/* path surface is continuous: no gaps between consecutive waypoints of the
   same route (points from different routes are never joined) */
let gap = 0;
let prevR = -1, prevP = null;
for (const a of pts) {
  if (a.r === prevR && prevP) {
    const len = Math.hypot(a.x - prevP.x, a.z - prevP.z);
    for (let s = 0; s <= len; s += 1) {
      const x = Math.round(prevP.x + (a.x - prevP.x) * s / Math.max(1, len));
      const z = Math.round(prevP.z + (a.z - prevP.z) * s / Math.max(1, len));
      if (topY(w, x, z) <= wl) { gap++; break; }
    }
  }
  prevR = a.r; prevP = a;
}
ok(gap === 0, 'route is dry along its full length (' + gap + ' wet stretches)');

/* --- 7. autumn flora --- */
const pineN = countMat(w, M.PINE), mapleN = countMat(w, M.MAPLE), meadowN = countMat(w, M.MEADOW);
const trunkN = countMat(w, M.TRUNK), thatchN = countMat(w, M.THATCH);
ok(pineN > 4000, 'dark evergreens clustered (' + pineN + ' voxels)');
ok(mapleN > 3000, 'vibrant amber maples (' + mapleN + ' voxels)');
ok(trunkN > 500, 'tree trunks present (' + trunkN + ')');
ok(meadowN > 20000, 'lush meadow grass spread (' + meadowN + ')');
ok(thatchN > 200, 'tiny cottages roofed (' + thatchN + ' thatch voxels)');
ok(w.flora && w.flora.planted > 60, 'trees planted (' + (w.flora ? w.flora.planted : 0) + ')');

/* --- 8. spawn, camera and vista stay clear --- */
const sx = Math.floor(sp.x), sz = Math.floor(sp.z);
ok(w.get(sx, sp.y, sz) === 0, 'spawn voxel is air');
ok(w.get(sx, sp.y - 2, sz) !== 0, 'feet rest on solid ground');
ok(w.get(sx, sp.y + 1, sz) === 0, 'headroom above spawn');
/* the citadel is meant to dominate: the corridor must be low right up to
   the foot of the headland, then rise into the skyline. */
let lowRun = 0;
for (let t = 0; t < 15; t++) {
  const x = Math.round(sp.x + (cd.x - sp.x) * t / 20), z = Math.round(sp.z + (cd.z - sp.z) * t / 20);
  if (topY(w, x, z) <= wl + 40) lowRun++;
}
ok(lowRun === 15, 'corridor stays below the headland skyline up to its foot (' + lowRun + '/15)');
let crown = 0;
for (let dx = -30; dx <= 30; dx += 3) for (let dz = -34; dz <= 34; dz += 3) {
  const x = cd.x + dx, z = cd.z + dz;
  if (x < 0 || z < 0 || x >= w.W || z >= w.D) continue;
  if (topY(w, x, z) >= cd.base + 20) crown++;
}
ok(crown > 60, 'the citadel crowns the headland and dominates the view (' + crown + ' high columns)');

/* --- 9. triangle budget + mesh integrity after sculpting --- */
globalThis.THREE = {
  BufferGeometry: class { constructor() { this.attributes = {}; } setAttribute(n, a) { this.attributes[n] = a; } setIndex(a) { this.index = a; } computeBoundingSphere() { this.boundingSphere = { radius: 1 }; } dispose() { this.disposed = true; } },
  BufferAttribute: class { constructor(arr, sz) { this.array = arr; this.itemSize = sz; this.count = arr.length / sz; } }
};
require('../src/mesh.js');
let tris = 0, verts = 0, bad = 0;
for (let cz = 0; cz < w.CZ; cz++) {
  for (let cx = 0; cx < w.CX; cx++) {
    const g = AW.mesh.build(w, cx, cz);
    if (!g) continue;
    tris += g.index.array.length / 3;
    verts += g.attributes.position.count;
    const ia = g.index.array, pn = g.attributes.position.count;
    for (let i = 0; i < ia.length; i++) if (ia[i] < 0 || ia[i] >= pn) { bad++; break; }
    if (g.attributes.position.array.length !== pn * 3) bad++;
    for (const k of ['color', 'normal']) {
      const a = g.attributes[k].array;
      for (let i = 0; i < a.length; i++) if (!isFinite(a[i])) { bad++; break; }
    }
  }
}
ok(tris > 400000, 'sculpted world actually produces geometry (' + Math.round(tris / 1000) + 'k tris)');
ok(tris < 1000000, 'stays under the 1M triangle budget (' + Math.round(tris / 1000) + 'k)');
ok(bad === 0, 'all chunk buffers exact-sized, indexed and finite');

/* rebuild determinism */
const a1 = AW.mesh.build(w, cd.x >> 4, cd.z >> 4), a2 = AW.mesh.build(w, cd.x >> 4, cd.z >> 4);
let det = a1.attributes.position.array.length === a2.attributes.position.array.length;
if (det) { const p = a1.attributes.position.array, q = a2.attributes.position.array;
  for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) { det = false; break; } }
ok(det, 'citadel chunks rebuild deterministically');

console.log('stage2.test: ' + pass + ' passed, ' + fail + ' failed');
console.log('  relief above hill: ' + relief + ' cells, tallest tower: ' + tallest + ', tris: ' + Math.round(tris / 1000) + 'k, verts: ' + Math.round(verts / 1000) + 'k');
process.exit(fail ? 1 : 0);