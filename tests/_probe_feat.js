'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'src', 'noise.js'));
require(path.join(__dirname, '..', 'src', 'world.js'));
const W = globalThis.AW.world, World = W.World, H = W.H;
function shash(seed, x, y, salt) {
  const N = globalThis.AW.noise;
  var s = (seed | 0) ^ (salt | 0);
  return N.hash2(Math.imul(x | 0, 374761393) ^ Math.imul(s, 668265263),
    Math.imul(y | 0, 2246822519) ^ Math.imul(s >>> 3, 3266489917));
}
const S = 24;
for (const seed of [17, 99]) {
  const w = new World(seed);
  let cells = 0, trees = 0, cab = 0, minTop = 1e9, maxTop = -1, close = 0;
  const pts = [];
  for (let fz = -12; fz <= 12; fz++) for (let fx = -12; fx <= 12; fx++) {
    const ax = fx * S, az = fz * S;
    if (!w.isFar(ax, az)) continue;
    const h = w.heightAt(ax, az);
    if (h <= W.WL + 1 || h >= H - W.CABIN_H - 8) continue;
    const b = w.biomeAt(ax, az); if (b < 0) continue;
    cells++;
    if (shash(seed, fx, fz, 0x5E77) < W.CABIN_RATE && h > W.WL + 3) {
      let flat = true;
      for (let dx = -W.CABIN_R - W.TREE_RAD; dx <= W.CABIN_R + W.TREE_RAD && flat; dx += 3)
        for (let dz = -W.CABIN_R - W.TREE_RAD; dz <= W.CABIN_R + W.TREE_RAD && flat; dz += 3)
          if (Math.abs(w.heightAt(ax + dx, az + dz) - h) > 2) flat = false;
      if (flat) { cab++; continue; }
    }
    const cr = shash(seed, ax, az, 0xC10D);
    if (b === 1 && cr < W.TREE_RATE) {
      const clump = shash(seed, fx >> 1, fz >> 1, 0x7A55);
      if (clump > 0.5 || cr < W.TREE_RATE * 0.55) {
        const rad = 4 + Math.floor(shash(seed, ax + 3, az - 5, 0x0D2E) * 3);
        const top = 22 + Math.floor(shash(seed, ax, az + 4, 0x1F3B) * 24);
        trees++; pts.push([ax, az]);
        minTop = Math.min(minTop, top); maxTop = Math.max(maxTop, top);
      }
    }
  }
  for (const p of pts) { let best = 1e9; for (const q of pts) { if (p === q) continue; best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1])); } if (best < 24) close++; }
  console.log('seed', seed, 'cells', cells, 'trees', trees, (trees / cells * 100).toFixed(1) + '%',
    'cabins', cab, 'topRange', minTop + '..' + maxTop, 'spacing<24', close);
}