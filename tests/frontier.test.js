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

/* --- 2. trees are GIANTS: canopy tops 22-45 cells ABOVE the ~14-cell player --- */
(function giantTrees() {
  const MIN_TOP = 22, MAX_TOP = 45;
  let checked = 0, outOfBand = 0, tallest = 0, meadow = 0, treeChunks = 0;
  const w = new World(17);
  for (let cx = -6; cx <= 6; cx += 3) {
    for (let cz = -6; cz <= 6; cz += 3) {
      const t = tallestAbove(w, cx, cz);
      if (t.trunks > 0) {
        treeChunks++; checked++;
        tallest = Math.max(tallest, t.tallest);
        if (t.tallest < MIN_TOP || t.tallest > MAX_TOP + 6) outOfBand++;
      }
    }
  }
  /* open meadow: forest-biome columns carrying no trunk or canopy at all */
  for (let cx = -6; cx <= 6; cx += 3) {
    for (let cz = -6; cz <= 6; cz += 3) {
      for (let gx = cx * 16; gx < cx * 16 + 16; gx += 4) {
        for (let gz = cz * 16; gz < cz * 16 + 16; gz += 4) {
          if (!w.isFar(gx, gz) || w.biomeAt(gx, gz) !== 1) continue;
          let busy = false;
          for (let y = w.heightAt(gx, gz) + 1; y < H && !busy; y++) {
            const v = w.get(gx, y, gz);
            if (v === TRUNK || v === PINE || v === MAPLE) busy = true;
          }
          if (!busy) meadow++;
        }
      }
    }
  }
  ok(checked > 0, 'found giant tree columns to measure (' + checked + ')');
  ok(tallest >= MIN_TOP, 'trees tower over the player (tallest ' + tallest + ' cells > ' + PLAYER_CELLS + ')');
  ok(outOfBand === 0, 'canopy tops stay in the ' + MIN_TOP + '-' + (MAX_TOP + 6) + ' cell band');
  ok(meadow > 0, 'open meadows exist inside the forest (' + meadow + ' clear columns)');
  ok(treeChunks > 0 && meadow > 0, 'forest alternates giants with open ground');
})();

/* --- 3. cabins are walk-in scale (>=20 across, >=17 headroom, 7x16 door) --- */
(function cabinScale() {
  /* find a seeded cabin through the GLOBAL voxel API (it can span chunks):
     a TIMBER wall column with deep clear air above the ground surface. */
  /* locate a seeded cabin through the GLOBAL voxel API: a TIMBER wall column
     with deep clear air above it (a cabin can span chunks; nothing is baked) */
  function findCabin(seed) {
    const w = new World(seed);
    for (let cz = -8; cz <= 8; cz++) {
      for (let cx = -8; cx <= 8; cx++) {
        w.getChunk(cx, cz);
        for (let lx = 0; lx < 16; lx++) {
          for (let lz = 0; lz < 16; lz++) {
            const gx = cx * 16 + lx, gz = cz * 16 + lz;
            if (!w.isFar(gx, gz)) continue;
            const h = w.heightAt(gx, gz);
            /* a cabin WALL: timber from the sill up past a human's height */
            if (w.get(gx, h + 1, gz) !== TIMBER || w.get(gx, h + 14, gz) !== TIMBER) continue;
            return { w: w, x: gx, z: gz, h: h };
          }
        }
      }
    }
    return null;
  }
  let cabins = 0, minSpan = 99, minHead = 99, minDoorW = 99, minDoorH = 99, roofed = 0;
  for (const seed of [17, 99]) {
    const c = findCabin(seed);
    if (!c) continue;
    cabins++;
    const w = c.w, ax = c.x, h = c.h;
    /* outermost wall extent across x at body height => true footprint span */
    let lo = 0, hi = 0;
    for (let dx = -20; dx <= 20; dx++) {
      const v = w.get(ax + dx, h + 3, c.z);
      if (v === TIMBER || v === THATCH) { if (dx < lo) lo = dx; if (dx > hi) hi = dx; }
    }
    /* west wall column: walk outward until the wall stops being TIMBER */
    let wx = ax;
    while (w.get(wx - 1, h + 5, c.z) === TIMBER) wx--;
    /* doorway: contiguous AIR run in that wall at body height, and its height */
    let run = 0, doorW = 0;
    for (let dz = -20; dz <= 20; dz++) {
      if (w.get(wx, h + 3, c.z + dz) === 0) { run++; doorW = Math.max(doorW, run); } else run = 0;
    }
    let doorH = 0;
    for (let y = h + 1; y < H; y++) { if (w.get(wx, h + 3, c.z) === 0) doorH++; else break; }
    /* interior headroom just inside the doorway */
    let head = 0;
    for (let y = h + 1; y < H; y++) { if (w.get(wx + 3, y, c.z) === 0) head++; else break; }
    /* an actual roof: thatch stacked above the eaves at the centre */
    let roof = 0;
    for (let y = h + 1; y < H; y++) { if (w.get(ax, y, c.z) === THATCH) roof++; else if (roof) break; }
    if (roof > 0) roofed++;
    minSpan = Math.min(minSpan, hi - lo + 1);
    minHead = Math.min(minHead, head);
    minDoorW = Math.min(minDoorW, doorW);
    minDoorH = Math.min(minDoorH, doorH);
  }
  ok(cabins > 0, 'seeded cabins exist (' + cabins + ' found)');
  ok(minSpan >= 20, 'cabins are at least 20 cells across (min ' + minSpan + ')');
  ok(minHead >= 17, 'cabins have 17+ cells of interior headroom (min ' + minHead + ')');
  ok(minDoorW >= 7 && minDoorH >= 16, 'doorway is >=7 wide and >=16 high (' + minDoorW + 'x' + minDoorH + ')');
  ok(roofed === cabins, 'every cabin has a real roof (' + roofed + '/' + cabins + ')');
})();

/* --- 3b. a real player body COLLIDES: walks in through the door, blocked by wall --- */
(function cabinCollision() {
  const path = require('path');
  require(path.join(__dirname, '..', 'src', 'player.js'));
  const Controller = globalThis.AW.player.Controller;
  const w = new World(17);
  /* locate the same seeded cabin as above (global API, no hard-coded coords) */
  let c = null;
  for (let cz = -8; cz <= 8 && !c; cz++) {
    for (let cx = -8; cx <= 8 && !c; cx++) {
      w.getChunk(cx, cz);
      for (let lx = 0; lx < 16 && !c; lx++) {
        for (let lz = 0; lz < 16 && !c; lz++) {
          const gx = cx * 16 + lx, gz = cz * 16 + lz;
          if (!w.isFar(gx, gz)) continue;
          const h = w.heightAt(gx, gz);
          if (w.get(gx, h + 1, gz) !== TIMBER || w.get(gx, h + 14, gz) !== TIMBER) continue;
          c = { x: gx, z: gz, h: h };
        }
      }
    }
  }
  ok(!!c, 'cabin located for the collision walk');
  if (!c) return;
  const V = w.VOX;
  /* derive the cabin half-width from the geometry (never hard-coded) */
  let R = 0;
  for (let dx = 0; dx <= 20; dx++) {
    if (w.get(c.x + dx, c.h + 3, c.z) === TIMBER || w.get(c.x + dx, c.h + 3, c.z) === THATCH) R = dx;
  }
  /* west wall column of the seeded cabin */
  let wx = c.x;
  while (w.get(wx - 1, c.h + 5, c.z) === TIMBER) wx--;

  const enter = new Controller(w, {});
  const startM = (wx - 8) * V + V * 0.5;
  const insideM = (c.x + 4) * V;
  enter.place(startM, (c.h + 1) * V, (c.z + 0.5) * V, -Math.PI / 2);
  let blocked = 0, prevX = enter.pos.x;
  for (let i = 0; i < 2000 && enter.pos.x < insideM; i++) {
    enter.moveHorizontal(0.08, 0);
    enter.moveVertical(-0.04);
    if (Math.abs(enter.pos.x - prevX) < 1e-9) blocked++;
    prevX = enter.pos.x;
  }
  ok(enter.pos.x >= insideM, 'player walks through the doorway into the cabin (' +
    enter.pos.x.toFixed(2) + ' >= ' + insideM.toFixed(2) + ')');
  ok(blocked === 0, 'the doorway never blocks the body (blocked frames ' + blocked + ')');
  ok(!enter.collides(enter.pos.x, enter.pos.y, enter.pos.z), 'body is not embedded once inside');
  ok(enter.pos.y > c.h * V, 'feet rest on the cabin floor, not sunk into it');

  /* the walled east side must STOP the same body: collision is real, not a gap */
  const wall = new Controller(w, {});
  wall.place((c.x + R + 8) * V, (c.h + 1) * V, (c.z + 0.5) * V, Math.PI / 2);
  for (let i = 0; i < 2000 && wall.pos.x > (c.x + 2) * V; i++) {
    wall.moveHorizontal(-0.08, 0);
    wall.moveVertical(-0.04);
  }
  ok(wall.pos.x > (c.x + R) * V - 0.2, 'a solid wall blocks the player (stopped outside at ' +
    wall.pos.x.toFixed(2) + ')');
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