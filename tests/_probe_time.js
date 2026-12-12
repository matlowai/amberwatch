'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'src', 'noise.js'));
require(path.join(__dirname, '..', 'src', 'world.js'));
const AW = globalThis.AW, W = AW.world, World = W.World, H = W.H;
const TIMBER = W.TIMBER;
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
          if (w.get(gx, h + 1, gz) !== TIMBER) continue;
          let clear = 0;
          for (let y = h + 1; y < H; y++) { if (w.get(gx, y, gz) === 0) clear++; else break; }
          if (clear >= 17) { console.log('seed', seed, 'cabin at', gx, gz, 'h', h, 'clear', clear); return { w, x: gx, z: gz, h }; }
        }
      }
    }
  }
  console.log('seed', seed, 'NO CABIN');
  return null;
}
const t0 = Date.now();
findCabin(17);
console.log('seed17 find ms', Date.now() - t0);
const t1 = Date.now();
findCabin(99);
console.log('seed99 find ms', Date.now() - t1);