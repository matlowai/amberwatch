'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'src', 'noise.js'));
require(path.join(__dirname, '..', 'src', 'world.js'));
require(path.join(__dirname, '..', 'src', 'player.js'));
const AW = globalThis.AW, W = AW.world, World = W.World, H = W.H, WL = W.WL;
const w = new World(17);
const ax = -264, az = -288, h = w.heightAt(ax, az), R = 11;
const wx = ax - R;                       /* west wall column */
console.log('surf', h, 'westWall', wx, '(anchor', ax + ')');
/* 1. wall integrity: TIMBER from sill to eave on all four sides away from door */
let wallOK = true;
for (let dy = 1; dy <= 12; dy++) {
  if (w.get(ax + R, h + dy, az) !== W.TIMBER) wallOK = false;
  if (w.get(ax, h + dy, az - R) !== W.TIMBER) wallOK = false;
  if (w.get(ax, h + dy, az + R) !== W.TIMBER) wallOK = false;
}
console.log('other walls solid:', wallOK);
/* 2. roof: THATCH above the eave at centre */
let roof = 0;
for (let y = h + 1; y < H; y++) if (w.get(ax, y, az) === W.THATCH) roof++; else if (roof) break;
console.log('roof thatch layers at centre:', roof);
/* 3. doorway: contiguous AIR run in the west wall at body height + headroom */
let run = 0, best = 0;
for (let dz = -R; dz <= R; dz++) { if (w.get(wx, h + 3, az + dz) === 0) { run++; best = Math.max(best, run); } else run = 0; }
let head = 0;
for (let y = h + 1; y < H; y++) { if (w.get(wx, h + 3, az) === 0) head++; else break; }
console.log('door width', best, 'door headroom at jamb', head);
/* 4. REAL player walk-in */
const C = new AW.player.Controller(w, {});
const V = w.VOX;
const start = (wx - 8) * V, inside = (ax + R - 3) * V;
C.place(start + V * 0.5, (h + 1) * V, (az + 0.5) * V, -Math.PI / 2);
let blocked = 0, prev = C.pos.x;
for (let i = 0; i < 1500 && C.pos.x < inside; i++) {
  C.moveHorizontal(0.08, 0); C.moveVertical(-0.04);
  if (Math.abs(C.pos.x - prev) < 1e-9) blocked++;
  prev = C.pos.x;
}
console.log('walk-in: x', C.pos.x.toFixed(2), 'target', inside.toFixed(2), 'entered', C.pos.x >= inside,
  'blocked', blocked, 'embedded', C.collides(C.pos.x, C.pos.y, C.pos.z));
/* 5. a WALL blocks: same walk but from the east side (no door there) */
const C2 = new AW.player.Controller(w, {});
C2.place((ax + R + 8) * V, (h + 1) * V, (az + 0.5) * V, Math.PI / 2);
let p2 = C2.pos.x;
for (let i = 0; i < 1500 && C2.pos.x > (ax + 3) * V; i++) { C2.moveHorizontal(-0.08, 0); C2.moveVertical(-0.04); }
console.log('east side (walled): stopped at x', C2.pos.x.toFixed(2), 'outside', C2.pos.x > (ax + R) * V - 0.2);