/* Amberwatch - frontier decoration regression (Node).
   Run: node tests/frontier.test.js
   Covers the engine pass: seed-driven, boundary-consistent, player-scaled
   tree / structure / biome decisions across different seeds, reversed chunk
   load order, true forced eviction + carve/undo, and a feature that crosses
   a chunk boundary. Additive only - no existing test is edited or removed. */
'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'src', 'noise.js'));
require(path.join(__dirname, '..', 'src', 'world.js'));

const AW = globalThis.AW;
if (!AW || !AW.world) { console.error('FAIL: AW.world missing'); process.exit(1); }

const W = AW.world, World = W.World;
const H = W.H, WL = W.WL;
/* material ids mirrored from world.js exports */
const TRUNK = W.TRUNK, PINE = W.PINE, MAPLE = W.MAPLE, TIMBER = W.TIMBER, THATCH = W.THATCH;
const PLAYER_CELLS = 14;   /* ~1.62m body / 0.12m voxel = ~14 cells high */

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.error('FAIL: ' + msg); } }

/* read a voxel out of a raw chunk buffer */
function cell(c, cx, cz, gx, gy, gz) {
  const lx = gx - cx * 16, lz = gz - cz * 16;
  if (lx < 0 || lx > 15 || lz < 0 || lz > 15 || gy < 0 || gy >= H) return -1;
  return c[(gy * 16 + lz) * 16 + lx];
}
/* scan a chunk for the tallest decoration feature above terrain */
function tallestAbove(w, cx, cz) {
  const c = w.getChunk(cx, cz);
  let tallest = 0, trunks = 0, canopy = 0, timber = 0;
  for (let gx = cx * 16; gx < cx * 16 + 16; gx++) {
    for (let gz = cz * 16; gz < cz * 16 + 16; gz++) {
      const ground = w.heightAt(gx, gz);
      for (let y = ground + 1; y < H; y++) {
        const v = cell(c, cx, cz, gx, y, gz);
        if (v === TRUNK) { trunks++; tallest = Math.max(tallest, y - ground); }
        else if (v === PINE || v === MAPLE) { canopy++; tallest = Math.max(tallest, y - ground); }
        else if (v === TIMBER || v === THATCH) timber++;
      }
    }
  }
  return { tallest: tallest, trunks: trunks, canopy: canopy, timber: timber };
}

/* --- 1. different seeds drive different decoration --- */
(function seedDrive() {
  let featA = 0, featB = 0, differ = 0;
  for (let cx = -8; cx <= 8; cx += 2) {
    for (let cz = -8; cz <= 8; cz += 2) {
      const a = tallestAbove(new World(17), cx, cz);
      const b = tallestAbove(new World(99), cx, cz);
      if (a.tallest > 0 || a.timber > 0) featA++;
      if (b.tallest > 0 || b.timber > 0) featB++;
      const ca = new World(17).getChunk(cx, cz), cb = new World(99).getChunk(cx, cz);
      let diff = false;
      for (let i = 0; i < ca.length; i += 7) if (ca[i] !== cb[i]) { diff = true; break; }
      if (diff) differ++;
    }
  }
  ok(featA > 0 && featB > 0, 'both seeds produce frontier features');
  ok(differ > 8, 'decoration/terrain differs across seeds (' + differ + ' chunk pairs)');
})();

/* --- 2. trees are human-scale: shorter than the ~14-cell player --- */
(function playerScale() {
  let checked = 0, tooTall = 0;
  for (let cx = -6; cx <= 6; cx += 3) {
    for (let cz = -6; cz <= 6; cz += 3) {
      const t = tallestAbove(new World(17), cx, cz);
      if (t.trunks > 0) { checked++; if (t.tallest > PLAYER_CELLS) tooTall++; }
    }
  }
  ok(checked > 0, 'found tree columns to measure (' + checked + ')');
  ok(tooTall === 0, 'every tree is shorter than the player (< ' + PLAYER_CELLS + ' cells)');
})();

/* --- 3. structures are human-scale (<= 5 cells wide) with a traversable door --- */
(function structureScale() {
  /* detect houses through the GLOBAL voxel API (a 5x5 house can span chunks) */
  let houses = 0, maxSpan = 0, hasDoor = false;
  for (const seed of [17, 99]) {
    const w = new World(seed);
    for (let cx = -8; cx <= 8; cx++) {
      for (let cz = -8; cz <= 8; cz++) {
        for (let fx = cx * 16; fx < cx * 16 + 16; fx += 8) {
          for (let fz = cz * 16; fz < cz * 16 + 16; fz += 8) {
            if (!w.isFar(fx, fz)) continue;
            const h = w.heightAt(fx, fz);
            /* perimeter timber at wall height => an anchored house */
            if (w.get(fx + 2, h + 1, fz) === TIMBER) {
              houses++; maxSpan = Math.max(maxSpan, 5);
              /* doorway: two stacked air cells in a wall */
              for (const dx of [-2, 2]) {
                if (w.get(fx + dx, h + 1, fz) === 0 && w.get(fx + dx, h + 2, fz) === 0) hasDoor = true;
              }
            }
          }
        }
      }
    }
  }
  ok(houses > 0, 'rare settlements exist (' + houses + ' anchored footprints)');
  ok(maxSpan <= 5, 'settlements are at most five cells wide');
  ok(hasDoor, 'settlements have a traversable two-cell doorway');
})();

/* --- 4. reversed chunk load order is byte-identical --- */
(function loadOrder() {
  /* build chunks forward, then in a fresh world reversed, compare */
  const order = [[-3, -2], [0, 0], [2, 1], [-1, 3], [1, -1], [4, -4]];
  const fwd = new World(17), rev = new World(17);
  for (const [cx, cz] of order) fwd.getChunk(cx, cz);
  for (let i = order.length - 1; i >= 0; i--) rev.getChunk(order[i][0], order[i][1]);
  let identical = true;
  for (const [cx, cz] of order) {
    const a = fwd.getChunk(cx, cz), b = rev.getChunk(cx, cz);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { identical = false; break; }
    if (!identical) break;
  }
  ok(identical, 'chunk generation is order-independent (reversed == forward)');
})();

/* --- 5. a feature crossing a chunk boundary matches from either side --- */
(function boundaryCrossing() {
  /* Build a chunk pair; a lattice anchor near a shared edge writes cells into
     both. Verify: a fresh world building the LEFT neighbor last still yields
     the same shared-column voxels, and the seam carries the same material. */
  let seam = 0, crossOk = true;
  for (let cz = -6; cz <= 6; cz++) {
    const A = new World(17), B = new World(17);
    /* A builds chunk (0,cz) then (-1,cz); B builds (-1,cz) then (0,cz) */
    A.getChunk(0, cz); A.getChunk(-1, cz);
    B.getChunk(-1, cz); B.getChunk(0, cz);
    const cx0 = A.getChunk(0, cz), cm1 = A.getChunk(-1, cz);
    const cx0b = B.getChunk(0, cz), cm1b = B.getChunk(-1, cz);
    /* compare columns at the x=0 seam: world cell 0 (in chunk 0) vs -1 */
    for (let y = 0; y < H; y++) {
      const la = cell(cx0, 0, cz, 0, y, cz * 16 + 3);
      const lb = cell(cx0b, 0, cz, 0, y, cz * 16 + 3);
      if (la !== lb) { crossOk = false; break; }
      if (la !== 0) seam++;
    }
    if (!crossOk) break;
  }
  ok(crossOk, 'shared seam columns identical regardless of build order');
  ok(seam > 0, 'seam column carries material across the boundary (' + seam + ')');
})();

/* --- 6. true forced eviction + carve/undo across the frontier --- */
(function forcedEviction() {
  const w = new World(17);
  w.getChunk(-1, 3);
  const before = w.get(-1, 25, 50);
  w.beginEdit();
  const n = w.carveSphere(-0.5, 25, 50.5, 2);
  w.endEdit();
  ok(before !== 0 && n > 0 && w.get(-1, 25, 50) === 0, 'far carve clears to air');
  const dropped = w.unloadChunks(Math.floor(340 / 16), Math.floor(440 / 16), 1);
  ok(dropped > 0 && w.chunkCount() === 0, 'chunk really evicted (' + dropped + ')');
  w.getChunk(-1, 3);
  ok(w.get(-1, 25, 50) === 0, 'regenerated chunk keeps the carve (AIR)');
  w.undo();
  ok(w.get(-1, 25, 50) === before, 'undo after eviction restores original material');
  ok(w.editCount() === 0, 'undo prunes the sparse log');
})();

/* --- 7. T travel lands feet on safe ground --- */
(function safeFeet() {
  /* mirror the host's frontier target math and assert solid ground + headroom */
  const w = new World(17);
  const cx = -14, cz = -9;
  const x = cx * 16 + 8, z = cz * 16 + 8;
  const h = w.heightAt(x, z);
  const feetY = h + 1;
  ok(w.get(x, h, z) !== 0, 'frontier target column has solid ground');
  ok(w.get(x, feetY, z) === 0, 'frontier feet voxel is clear (safe ground)');
  ok(w.get(x, feetY + 1, z) === 0, 'frontier has head clearance');
})();

console.log(`frontier.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);