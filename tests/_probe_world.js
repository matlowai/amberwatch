/* Read-only probe: verify restored world.js invariants. Not a test suite. */
'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'src', 'noise.js'));
require(path.join(__dirname, '..', 'src', 'world.js'));
const AW = globalThis.AW;
const W = AW.world, World = W.World;
const { H, WL } = W;

const w = new World(1234);

/* 1. 16x16 chunk addressing with full-height columns (not capped at y=15) */
const c = w.getChunk(20, -7);  // far overworld chunk, negative coords
console.log('chunk len =', c.length, 'expected', 16 * H * 16, c.length === 16 * H * 16 ? 'OK' : 'BAD');

/* column addressing: index = (y*H + lz)*16 + lx must reach y=H-1 */
let maxSolid = 0;
for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
  for (let y = H - 1; y >= 0; y--) {
    if (c[(y * H + lz) * 16 + lx]) { if (y > maxSolid) maxSolid = y; break; }
  }
}
console.log('max solid y in chunk =', maxSolid, maxSolid > 15 ? 'OK (not capped at 15)' : 'CHECK');

/* highland-ish sample via heightAt: check heights exceed 15 somewhere */
let hmax = 0;
for (let x = -2000; x < 2000; x += 37) for (let z = -2000; z < 2000; z += 41) {
  const h = w.heightAt(x, z);
  if (h > hmax) hmax = h;
}
console.log('heightAt max sample =', hmax, hmax > 15 ? 'OK' : 'BAD');

/* 2. get/set roundtrip through chunk cache at a far column */
const fx = 20 * 16 + 3, fz = -7 * 16 + 5;
const vy = w.surfaceY(fx, fz);
console.log('far column surfaceY =', vy, 'get=', w.get(fx, vy, fz), 'above=', w.get(fx, vy + 1, fz));
w.set(fx, vy, fz, 9);
console.log('set/get roundtrip:', w.get(fx, vy, fz) === 9 ? 'OK' : 'BAD');
w.set(fx, vy, fz, 0);

/* 3. carving survives unload: carve far chunk, unload, reload, compare */
w.beginEdit();
const n = w.carveSphere(fx, vy, fz, 2);
const committed = w.endEdit();
console.log('carved/endEdit =', n, committed, committed > 0 ? 'OK' : 'BAD');
const carvedVal = w.get(fx, vy, fz);
w.unloadChunks(20, -7, 0);   // drop even this chunk
const reloaded = w.get(fx, vy, fz);  // regenerates + replays edit log
console.log('edit survives unload:', carvedVal === 0 && reloaded === 0 ? 'OK' : 'BAD',
  '(carved=' + carvedVal + ', reloaded=' + reloaded + ')');

/* 4. exact undo restores pre-carve state */
const before = w.get(fx, w.surfaceY(fx, fz), fz);
const restored = w.undo();
const after = w.get(fx, w.surfaceY(fx, fz), fz);
console.log('undo restored', restored, 'voxels; state:', before !== after ? 'restored OK' : 'CHECK',
  '(before=' + before + ', after=' + after + ')');

/* 5. valley API still present */
console.log('valley API:', ['spawn','overlookView','headland','bridge','path','baseH','lakeAt','isFar','heightAt','biomeAt','surfaceY','getChunk','updateChunks','unloadChunks','markDirty','carveSphere','endEdit','undo','editCount','chunkCount']
  .every(k => (World.prototype[k] !== undefined) || (w[k] !== undefined)) ? 'all present OK' : 'MISSING');

/* 6. determinism */
const w2 = new World(1234);
let same = true;
for (let x = 0; x < W.W; x += 53) for (let z = 0; z < W.D; z += 47) {
  if (w.heightAt(x, z) !== w2.heightAt(x, z)) same = false;
}
console.log('determinism:', same ? 'OK' : 'BAD');
console.log('spawn:', JSON.stringify(w.spawn), 'overlook padY:', w.overlookView.padY);