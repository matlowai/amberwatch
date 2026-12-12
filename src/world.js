/* Amberwatch - world core + INFINITE SEED-DRIVEN OVERWORLD.
   Seeded alpine valley (starting region, unchanged) extending in every
   direction into a continuously explorable voxel world:
     - chunks are 16x16 full-height, ANY integer coords incl. negative
     - heightAt/biomeAt are pure seed functions; the valley footprint uses
       the baked base-height field so the starting region never shifts
     - border feathering (24 voxels) keeps transitions navigable
     - trees (forest/plains) + rare timber settlements generated per column
     - bounded chunk residency (LRU) + sparse persistent edit log: carving
       survives unload/reload; regeneration is byte-identical for the seed
     - updateChunks(focusVoxels) per frame: budgeted generate + dirty
   Storage inside the valley: single Uint8Array index (y*D+z)*W+x.
   Editing: batched sphere carving with exact undo (old voxel values stored).
   Dirty tracking: chunk keys (number = valley, "cx,cz" string = overworld)
   with seam + diagonal neighbor marking. Attaches to global AW.world. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};
  var N = AW.noise;

  var W = 480, H = 144, D = 320;   // valley (starting region) size in voxels
  var CS = 16;                     // chunk footprint 16x16, full column height
  var CX = W / CS, CZ = D / CS;    // 30 x 20 chunks
  var VOX = 0.12;                  // meters per voxel (~12 cm)
  var SEED = 20240613;

  var AIR = 0, GRASS = 1, DIRT = 2, ROCK = 3, SAND = 4;
  /* stage 2 palette: citadel + autumn landscape */
  var CREAM = 5, ROOF = 6, GOLD = 7, SCARLET = 8, AMBER = 9,
    PINE = 10, TRUNK = 11, MAPLE = 12, MEADOW = 13, TIMBER = 14, THATCH = 15;
  var WL = 16;                     // water level (voxel units)

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, t) { t = clamp((t - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* ---- chunk + edit key helpers (cx,cz any integers incl. negative) ---- */
  function ck(cx, cz) { return cx + ',' + cz; }
  function uk(x, y, z) { return x + ',' + y + ',' + z; }
  function parseCk(k) { var p = k.split(','); return { cx: +p[0], cz: +p[1] }; }
  function valleyKeyOf(cx, cz) {
    return (cx >= 0 && cx < CX && cz >= 0 && cz < CZ) ? (cz * CX + cx) : null;
  }

  /* ---- biome + terrain height: pure seed functions, incl. negative coords.
     biomeAt: 0 plains, 1 forest, 2 highlands, 3 desert. ---- */
  function biomeAt(seed, x, z) {
    var t = N.fbm(x * 0.0035, z * 0.0035, seed ^ 0xB1E9, 3);
    var m = N.fbm(x * 0.0028 + 41, z * 0.0028 - 17, seed ^ 0xC4CE, 3);
    if (t > 0.62 && m < 0.45) return 3;
    if (m > 0.52) return 1;
    return 0;
  }

  /* elevation outside the valley: rolling hills + ridges + detail, varied */
  function overworldHeight(seed, x, z) {
    var hills = 12 * N.fbm(x * 0.009, z * 0.009, seed ^ 0x77A1, 4);
    var ridge = 34 * Math.pow(N.fbm(x * 0.0032 - 9, z * 0.0032 + 3, seed ^ 0x3F0D, 2), 2.2);
    var detail = 5 * N.noise2(x * 0.05, z * 0.05, seed ^ 0x1234);
    return Math.round(clamp(WL - 2 + hills + ridge + detail, 1, H - 6));
  }

  /* ---- column fill: shared by the valley generator and chunk generator,
     so both produce identical terrain for the same seed. ---- */
  function fillColumn(set, lx, lz, h, biome) {
    for (var y = 0; y <= h && y < H; y++) {
      var m;
      if (biome === 3) {                       /* desert: sand column */
        m = (y >= h - 3) ? SAND : ROCK;
      } else if (biome === 2 && y === h && h > WL + 26) {
        m = ROCK;                              /* highland rock caps */
      } else {
        if (y === h) m = (h <= WL + 1) ? SAND : GRASS;
        else if (y >= h - 2) m = DIRT;
        else m = ROCK;
      }
      set(lx, y, lz, m);
    }
  }

  /* Surface decoration for one generated column: trees by biome + rare
     timber settlements. Pure function of seed + world coords. */
  function decorateColumn(set, get, lx, lz, h, biome, wx, wz) {
    if (biome < 0 || h <= WL + 1 || h >= H - 12) return;
    var r = N.hash2(wx * 3 + 101, wz * 5 + biome * 7919);
    if (biome === 1 && r < 0.16) {             /* forest: pine/maple tree */
      var th = 5 + Math.floor(N.hash2(wx, wz) * 4);
      for (var y = 1; y <= th; y++) set(lx, h + y, lz, TRUNK);
      var cr = 2 + ((r * 1e3) | 0) % 2;        /* canopy radius 2..3 */
      for (var cy = -1; cy <= 1; cy++) {
        for (var ax = -cr; ax <= cr; ax++) {
          for (var az = -cr; az <= cr; az++) {
            if (Math.abs(ax) + Math.abs(az) + Math.abs(cy) * 2 > cr + 1) continue;
            if (get(lx + ax, h + th + cy, lz + az) !== 0) continue;
            set(lx + ax, h + th + cy, lz + az,
              N.hash2(wx + cy, wz - ax) < 0.35 ? MAPLE : PINE);
          }
        }
      }
    } else if (biome === 0 && r < 0.05) {      /* plains: lone maple */
      for (var ty = 1; ty <= 5; ty++) set(lx, h + ty, lz, TRUNK);
      for (var my = -1; my <= 1; my++) {
        for (var mx = -1; mx <= 1; mx++) {
          if (get(lx + mx, h + 6 + my, lz + my) === 0) set(lx + mx, h + 6 + my, lz + my, MAPLE);
        }
      }
    }
    /* occasional settlement: rare deterministic 5x5 timber hut, doorway cut */
    var sr = N.hash2(wx >> 2, wz >> 2);
    if (sr < 0.05 && (wx & 3) === 1 && (wz & 3) === 1 &&
      h > WL + 2 && h < H - 20) {
      var wh = 4 + Math.floor(N.hash2((wx >> 2) * 7, (wz >> 2) * 11) * 3);
      for (var hx2 = -2; hx2 <= 2; hx2++) {
        for (var hz2 = -2; hz2 <= 2; hz2++) {
          var edge = (hx2 === -2 || hx2 === 2 || hz2 === -2 || hz2 === 2);
          if (edge) {
            for (var wy = 1; wy <= wh; wy++) set(lx + hx2, h + wy, lz + hz2, TIMBER);
            set(lx + hx2, h + wh + 1, lz + hz2, THATCH);
          } else {
            set(lx + hx2, h, lz + hz2, TIMBER);   /* floor */
          }
        }
      }
      /* doorway: two air voxels on the west wall */
      if (get(lx - 2, h + 1, lz) !== 0) set(lx - 2, h + 1, lz, AIR);
      if (get(lx - 2, h + 2, lz) !== 0) set(lx - 2, h + 2, lz, AIR);
    }
  }

  function World(seed) {
    this.seed = (seed === undefined) ? SEED : (seed | 0);
    this.W = W; this.H = H; this.D = D; this.CS = CS; this.CX = CX; this.CZ = CZ;
    this.VOX = VOX; this.WL = WL;
    this.eyeHeight = 1.5;            /* meters: normal human eye above the feet */
    this.data = new Uint8Array(W * H * D);
    this.dirty = new Set();          // number = valley key, "cx,cz" = overworld
    this._undoStack = [];
    this._eIdx = null; this._eVal = null; this._eN = 0; this._eFar = null;
    /* ---- infinite overworld state ----
       _chunks: "cx,cz" -> Uint8Array(16*H*16), lazily generated from the seed
       _lru:    residency order, most recent last; hard-capped by _chunkBudget
       _edits:  sparse persistent edit log "x,y,z" -> OLD voxel value, so
                 carving survives unload/reload and undoes exactly. */
    this._chunks = new Map();
    this._lru = [];
    this._chunkBudget = 800;         // bounded residency
    this._edits = new Map();
    this._gen();
  }

  /* Lake cross-section at column x: centerline zc and half-width hw. */
  World.prototype.lakeAt = function (x) {
    var t = clamp((x - W * 0.10) / (W * 0.80), 0, 1);
    var taper = Math.pow(Math.max(Math.sin(Math.PI * t), 0), 0.55);
    var s = this.seed;
    var zc = D * 0.45 + (N.fbm(x * 0.006, 3.7, s ^ 0x51A3, 3) - 0.5) * 26;
    var hw = D * 0.135 * taper + (N.fbm(x * 0.014, 9.1, s ^ 0x9E37, 2) - 0.5) * 10 * taper;
    return { zc: zc, hw: hw, taper: taper };
  };

  /* true when the (possibly negative) column lies in the starting valley */
  World.prototype.isFar = function (x, z) {
    return !(x >= 0 && x < W && z >= 0 && z < D);
  };

  /* Biome at (x,z) for overworld columns (valley columns: -1). */
  World.prototype.biomeAt = function (x, z) {
    if (!this.isFar(x, z)) return -1;
    if (this.heightAt(x, z) > WL + 34) return 2;   // rocky highlands
    return biomeAt(this.seed, x, z);
  };

  /* Terrain surface height at column (x,z). Inside the valley: the BAKED
     base height (identical to the generator, so the starting region never
     shifts). Outside: seed-driven elevation with a 24-voxel feathered blend
     into the valley edge so borders are navigable slopes, not cliffs.
     Deterministic for negative coords. */
  World.prototype.heightAt = function (x, z) {
    x = x | 0; z = z | 0;
    if (!this.isFar(x, z)) return this.baseH[z * W + x];
    var h = overworldHeight(this.seed, x, z);
    var cx = clamp(x, 0, W - 1), cz = clamp(z, 0, D - 1);
    var dxo = x - cx, dzo = z - cz;
    var edge = Math.sqrt(dxo * dxo + dzo * dzo);
    if (edge > 0) {
      var valleyEdge = this.baseH[cz * W + cx];
      h = Math.round(h + (valleyEdge - h) * smoothstep(0, 24, edge));
    }
    return clamp(h, 1, H - 6);
  };

  /* Bake the valley base-height field once; identical math to the original
     generator column loop so baseH and the baked data agree. */
  World.prototype._bakeBase = function () {
    var s = this.seed;
    var baseH = new Int16Array(W * D);
    var path = this.path, ox = this.overlook.x, oz = this.overlook.z;
    var hx = this.headland.x, hz = this.headland.z;
    var hdRx = this.headland.rx, hdRz = this.headland.rz;
    var bx = this.bridge.x, platY = this.bridge.y;
    var pNz = this.bridge.z0, pSz = this.bridge.z1, platR = this.bridge.radius;
    for (var z = 0; z < D; z++) {
      for (var x = 0; x < W; x++) {
        var lk = this.lakeAt(x);
        var dz = Math.abs(z - lk.zc);
        var shore = smoothstep(lk.hw * 0.55, lk.hw * 0.55 + 12, dz);
        var bank = smoothstep(D * 0.22, D * 0.47, Math.abs(z - D * 0.42));
        var hills = WL + 3 + 10 * N.fbm(x * 0.008, z * 0.008, s, 4)
          + 30 * bank * bank * (0.55 + 0.45 * N.fbm(x * 0.004 + 11, z * 0.004 - 7, s ^ 0x2C9D, 2));
        var h = (WL - 7) + (hills - (WL - 7)) * shore;   // lake basin floor

        /* headland: terraced raise (5-voxel steps), steepest at the rim */
        var hdx = (x - hx) / hdRx, hdz = (z - hz) / hdRz;
        var hm = 1 - Math.sqrt(hdx * hdx + hdz * hdz);
        if (hm > 0) {
          var terr = Math.round(30 * Math.pow(hm, 1.1) / 5) * 5;
          var hh = WL + terr * smoothstep(0, 0.15, hm);
          if (hh > h) h = hh;
        }

        /* south overlook bump with a flat summit + promenade cut */
        var odx = x - ox, odz = z - oz;
        var od = Math.sqrt(odx * odx + odz * odz);
        if (od < 18) {
          var side = Math.abs(-odx * 0.72 + odz * 0.69);
          if (side < 9 && od > 4) {
            var cut = 26 * smoothstep(9, 3, side) * smoothstep(18, 8, od);
            if (h - cut > WL + 9) h -= cut;
          }
          var ov = 16 * Math.pow(clamp(1 - od / 18, 0, 1), 1.3);
          if (WL + ov > h) h = WL + ov;
          if (od < 5 && WL + 14 > h) h = WL + 14;
        }

        /* stage-2 approach ramp off the south bank */
        var rvx = x - 276, rvz = z - 208;
        var rl = Math.sqrt(rvx * rvx + rvz * rvz);
        if (rl < 52) {
          var rampY = WL + 14 + 14 * smoothstep(0, 46, rl);
          var rw = smoothstep(52, 34, rl);
          h += (rampY - h) * rw * 0.9;
        }

        /* footpath: blend terrain toward the descending path grade */
        var bd = 1e9, bI = 0;
        for (var k = 0; k < path.length; k++) {
          var px = path[k].x - x, pz = path[k].z - z;
          var d2 = px * px + pz * pz;
          if (d2 < bd) { bd = d2; bI = k; }
        }
        bd = Math.sqrt(bd);
        if (bd < 5) {
          var pw = smoothstep(5, 1.5, bd);
          h += (path[bI].y - h) * pw;
        }

        /* bridge landing platforms: flat discs at platY */
        var b1x = x - bx, b1z = z - pNz, d1 = Math.sqrt(b1x * b1x + b1z * b1z);
        if (d1 < platR) { var w1 = smoothstep(platR, platR - 4, d1); h += (platY - h) * w1; }
        var b2x = x - bx, b2z = z - pSz, d2b = Math.sqrt(b2x * b2x + b2z * b2z);
        if (d2b < platR) { var w2 = smoothstep(platR, platR - 4, d2b); h += (platY - h) * w2; }

        baseH[z * W + x] = Math.round(clamp(h, 1, H - 8));
      }
    }
    this.baseH = baseH;
  };

  /* ---- chunk generation: deterministic from seed; edits replayed on top ---- */
  World.prototype.getChunk = function (cx, cz) {
    cx = cx | 0; cz = cz | 0;
    var key = ck(cx, cz);
    var c = this._chunks.get(key);
    if (c) { this._touch(key); return c; }
    c = new Uint8Array(16 * H * 16);
    function set(lx, y, lz, m) {
      if (y < 0 || y >= H) return;
      c[(y * H + lz) * 16 + lx] = m;
    }
    function get(lx, y, lz) {
      if (y < 0 || y >= H) return 0;
      return c[(y * H + lz) * 16 + lx];
    }
    var x0 = cx * 16, z0 = cz * 16;
    for (var lz = 0; lz < 16; lz++) {
      for (var lx = 0; lx < 16; lx++) {
        var wx = x0 + lx, wz = z0 + lz;
        var h = this.heightAt(wx, wz);
        var biome = this.isFar(wx, wz) ? this.biomeAt(wx, wz) : -1;
        fillColumn(set, lx, lz, h, biome);
        if (biome >= 0) decorateColumn(set, get, lx, lz, h, biome, wx, wz);
      }
    }
    /* replay persisted player edits that fall inside this chunk */
    if (this._edits.size) {
      this._edits.forEach(function (v, k) {
        var p = k.split(',');
        var ex = +p[0], ey = +p[1], ez = +p[2];
        var lx2 = ex - x0, lz2 = ez - z0;
        if (lx2 >= 0 && lx2 < 16 && lz2 >= 0 && lz2 < 16 && ey >= 0 && ey < H) {
          c[(ey * H + lz2) * 16 + lx2] = v;
        }
      });
    }
    this._chunks.set(key, c);
    this._touch(key);
    /* bounded residency: evict least-recently-used beyond the budget */
    while (this._lru.length > this._chunkBudget) {
      var oldKey = this._lru.shift();
      if (oldKey !== key) this._chunks.delete(oldKey);
    }
    return c;
  };

  World.prototype._touch = function (key) {
    var i = this._lru.indexOf(key);
    if (i >= 0) this._lru.splice(i, 1);
    this._lru.push(key);
  };

  /* Drop resident overworld chunk DATA beyond the keep radius around
     (ccx,ccz). Meshes are owned by the host (main/stream) and disposed
     there; far geometry data is dropped here - edits persist in the log.
     Valley chunks are NEVER unloaded. Returns number dropped. */
  World.prototype.unloadChunks = function (ccx, ccz, keepR) {
    var dropped = 0, r2 = (keepR + 1) * (keepR + 1);
    var self = this;
    this._chunks.forEach(function (c, key) {
      var p = parseCk(key);
      if (valleyKeyOf(p.cx, p.cz) !== null) return;      // keep the valley
      var dx = p.cx - ccx, dz = p.cz - ccz;
      if (dx * dx + dz * dz <= r2) return;
      self._chunks.delete(key);
      dropped++;
    });
    this._lru = this._lru.filter(function (k) { return self._chunks.has(k); });
    return dropped;
  };

  World.prototype.chunkCount = function () { return this._chunks.size; };
  World.prototype.editCount = function () { return this._edits.size; };

  /* ---- camera streaming: bounded per-frame work ----
     focus = {x,z} in VOXELS. Ensures the chunk window around the camera is
     generated (nearest-first, budgeted) and marked dirty for remesh, and
     unloads data beyond keepR+2. Call once per frame. */
  World.prototype.updateChunks = function (focus, opts) {
    opts = opts || {};
    var genBudget = opts.genBudget === undefined ? 2 : opts.genBudget;
    var keepR = opts.keepRadius === undefined ? 5 : opts.keepRadius;
    var ccx = Math.floor(focus.x / 16), ccz = Math.floor(focus.z / 16);
    var generated = 0;

    var missing = [];
    for (var dz = -keepR; dz <= keepR; dz++) {
      for (var dx = -keepR; dx <= keepR; dx++) {
        var cx = ccx + dx, cz = ccz + dz;
        if (valleyKeyOf(cx, cz) !== null) continue;   // valley always baked
        if (!this._chunks.has(ck(cx, cz))) {
          missing.push({ cx: cx, cz: cz, d2: dx * dx + dz * dz });
        }
      }
    }
    missing.sort(function (a, b) { return a.d2 - b.d2; });
    for (var mi = 0; mi < missing.length && generated < genBudget; mi++) {
      this.getChunk(missing[mi].cx, missing[mi].cz);
      this.markDirty(missing[mi].cx * 16, missing[mi].cz * 16);
      generated++;
    }

    /* unload far data (meshes disposed by the host) */
    this.unloadChunks(ccx, ccz, keepR + 2);

    return { generated: generated, pending: missing.length - generated, center: { cx: ccx, cz: ccz } };
  };

  World.prototype._gen = function () {
    var s = this.seed, data = this.data, x, y, z, i;

    /* --- footpath: south overlook -> water's edge (downhill) --- */
    var ox = Math.round(W * 0.62), oz = Math.round(D * 0.86);
    var lkO = this.lakeAt(ox);
    var zEdge = lkO.zc + lkO.hw * 0.55 + 3;
    var path = [];
    var STEPS = 48;
    for (var k = 0; k <= STEPS; k++) {
      var st = k / STEPS;
      path.push({
        x: ox + Math.sin(st * Math.PI) * 12,
        z: oz + (zEdge - oz) * st,
        y: (WL + 15) * (1 - smoothstep(0, 1, st)) + (WL + 1) * smoothstep(0, 1, st)
      });
    }
    this.path = path;
    this.overlook = { x: ox, z: oz };

    /* --- terraced headland on far (north) shore, across the lake --- */
    var hx = Math.round(W * 0.50);
    var lkH = this.lakeAt(hx);
    var hz = lkH.zc - lkH.hw * 0.25;             // juts into the lake
    var hdRx = W * 0.085, hdRz = D * 0.17;
    this.headland = { x: hx, z: Math.round(hz), rx: hdRx, rz: hdRz, top: WL + 30 };

    /* --- reserved level bridge route: two flat landing platforms --- */
    var bx = Math.round(W * 0.31);
    var lkB = this.lakeAt(bx);
    var platY = WL + 5;
    var pNz = Math.round(lkB.zc - lkB.hw * 0.45 - 10);  // north (far shore)
    var pSz = Math.round(lkB.zc + lkB.hw * 0.45 + 10);  // south (near shore)
    var platR = 9;
    this.bridge = { x: bx, y: platY, z0: pNz, z1: pSz, halfWidth: 5, radius: platR };

    /* bake the valley base-height field (one source of truth for the
       valley column heights and the overworld border feather) */
    this._bakeBase();

    /* valley columns: baked base height -> standard column fill */
    for (z = 0; z < D; z++) {
      for (x = 0; x < W; x++) {
        fillColumn(function (lx, yy, lz, m) { data[(yy * D + lz) * W + lx] = m; },
          x, z, this.baseH[z * W + x], -1);
      }
    }

    /* safe spawn: flat overlook summit, air above, solid below */
    var top = 0;
    for (y = H - 1; y >= 0; y--) {
      if (data[(y * D + oz) * W + ox]) { top = y; break; }
    }
    this.spawn = { x: ox + 0.5, y: top + 1, z: oz + 0.5 };
    for (var dy = 1; dy <= 3; dy++) {
      data[((top + dy) * D + oz) * W + ox] = AIR;   // guarantee head clearance
    }
    if (top < WL + 1) this.spawn.y = WL + 2;        // never spawn inside the lake

    /* stage 2 sculptors (these modules load before the first World is built) */
    if (AW.citadel && AW.citadel.build) AW.citadel.build(this);
    if (AW.bridgeWorks && AW.bridgeWorks.build) AW.bridgeWorks.build(this);
    if (AW.flora && AW.flora.build) AW.flora.build(this);
    /* foreground art pass: reflecting bay + arched stone crossing + edge foliage */
    if (AW.bay && AW.bay.build) AW.bay.build(this);

    /* ---- the poster overlook: a dedicated scenic vantage ----
       Carves a clean high pad on the south-east bank with a real graded ramp
       down to the shore, then records the exact eye position + gaze the host
       uses for the opening frame. The `spawn` field is left untouched so the
       reset/walk tests keep their footing. */
    this.sculptOverlook();
  };

  /* Raise a flat scenic pad on the south-east bank with a sloped descent, and
     record the poster camera framing (eye meters + lookAt meters). Deterministic. */
  World.prototype.sculptOverlook = function () {
    var M = this, H = M.H, data = M.data;
    var ox = 280, oz = 292;                 /* pad centre (voxels), SE bank */
    var top = M.surfaceY(ox, oz);
    var padY = Math.max(top, M.WL + 30);    /* raised so the eye clears every ridge */
    var PADR = 6;
    function put(x, y, z, m) {
      x = x | 0; y = y | 0; z = z | 0;
      if (x < 0 || z < 0 || x >= M.W || z >= M.D || y < 0 || y >= H) return;
      data[(y * M.D + z) * M.W + x] = m;
    }
    /* flat pad: column graded to padY with a grass cap over rock fill */
    function grade(x, z, y) {
      var t = M.surfaceY(x, z), yy;
      if (t > y) { for (yy = t; yy > y; yy--) put(x, yy, z, 0); }
      else {
        for (yy = t + 1; yy < y - 1; yy++) put(x, yy, z, M.ROCK);
        for (yy = Math.max(t + 1, y - 1); yy <= y; yy++) put(x, yy, z, M.GRASS);
      }
      put(x, y, z, M.GRASS);
    }
    var x0, z0, x1, z1, r2 = PADR * PADR;
    x0 = ox - PADR; x1 = ox + PADR; z0 = oz - PADR; z1 = oz + PADR;
    for (var z = z0; z <= z1; z++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - ox, dz = z - oz;
        if (dx * dx + dz * dz > r2) continue;
        grade(x, z, padY);
      }
    }
    /* real sloped ramp: a graded ribbon descending south from the pad edge */
    var rampEndY = M.surfaceY(ox, oz + 26);
    if (rampEndY > padY) rampEndY = padY;    /* never climb; only descend */
    var RSTEPS = 26;
    for (var s2 = 0; s2 <= RSTEPS; s2++) {
      var t = s2 / RSTEPS;
      var ry = Math.round(padY + (rampEndY - padY) * smoothstep(0, 1, t));
      var rz = oz + PADR - 2 + Math.round(t * 26);
      for (var wv = -2; wv <= 2; wv++) grade(ox + wv, rz + wv, ry);
    }
    /* head clearance above the pad so the eye is never inside a voxel */
    for (var dy2 = 1; dy2 <= 4; dy2++) {
      for (var zz = oz - PADR; zz <= oz + PADR; zz++) {
        for (var xx = ox - PADR; xx <= ox + PADR; xx++) {
          var ddx = xx - ox, ddz = zz - oz;
          if (ddx * ddx + ddz * ddz > r2) continue;
          put(xx, padY + dy2, zz, 0);
        }
      }
    }
    /* ---- record the poster framing (meters, for the host camera) ---- */
    var eyeY = (padY + 1) * M.VOX + M.eyeHeight;   /* normal human eye above the pad */
    /* gaze at the citadel's lower-midsection, biased so the castle sits just
       left of centre. world.test.js loads world.js WITHOUT the sculptors, so
       fall back to the headland centre when the citadel is not yet built. */
    var cd = M.citadel || null;
    var aim = cd ? {
      x: (cd.keep.x + 9) * M.VOX,
      y: (cd.base + 16) * M.VOX,
      z: (cd.gate.z + 4) * M.VOX
    } : {
      x: M.headland.x * M.VOX,
      y: (M.WL + 34) * M.VOX,
      z: M.headland.z * M.VOX
    };
    var fovRad = 74 * Math.PI / 180;             /* widened: full roofs + sky */
    var yaw = Math.atan2(-(aim.x - ox * M.VOX), -(aim.z - oz * M.VOX));
    M.overlookView = {
      x: ox, z: oz, padY: padY,
      eye: { x: (ox + 0.5) * M.VOX, y: eyeY, z: (oz + 0.5) * M.VOX },
      aim: aim, yaw: yaw, fov: fovRad
    };
    /* mark the edited columns for remesh */
    for (var mzz = z0 - 2; mzz <= z1 + 28; mzz += 1) {
      for (var mxx = x0 - 2; mxx <= x1 + 2; mxx += 1) M.markDirty(mxx, mzz);
    }
  };

  /* topmost solid voxel y in a column (0 if none). Works for valley AND
     streamed (incl. negative) columns: far columns generate on demand. */
  World.prototype.surfaceY = function (x, z) {
    x = x | 0; z = z | 0;
    if (this.isFar(x, z)) {
      for (var yf = H - 1; yf >= 0; yf--) if (this.get(x, yf, z)) return yf;
      return 0;
    }
    if (x < 0) x = 0; if (x >= W) x = W - 1;
    if (z < 0) z = 0; if (z >= D) z = D - 1;
    for (var y = this.H - 1; y >= 0; y--) if (this.data[(y * this.D + z) * this.W + x]) return y;
    return 0;
  };

  /* ---- accessors: one path for valley + streamed chunks ---- */
  World.prototype.get = function (x, y, z) {
    if (y < 0) return ROCK;              // bedrock below world
    if (y >= H) return AIR;
    x = x | 0; y = y | 0; z = z | 0;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      return this.data[(y * D + z) * W + x];
    }
    var cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    var c = this._chunks.get(ck(cx, cz));
    if (!c) c = this.getChunk(cx, cz);   /* load-on-read: you can never fall
                                            into unloaded space */
    return c[(y * H + (z - cz * 16)) * 16 + (x - cx * 16)];
  };

  World.prototype.set = function (x, y, z, m) {
    x = x | 0; y = y | 0; z = z | 0;
    if (y < 0 || y >= H) return false;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      this.data[(y * D + z) * W + x] = m;
    } else {
      var cx = Math.floor(x / 16), cz = Math.floor(z / 16);
      var c = this.getChunk(cx, cz);
      c[(y * H + (z - cz * 16)) * 16 + (x - cx * 16)] = m;
    }
    return true;
  };

  /* record one voxel edit in the persistent sparse log (old value) */
  World.prototype._logEdit = function (x, y, z, oldVal) {
    this._edits.set(uk(x, y, z), oldVal);
  };

  World.prototype.idx = function (x, y, z) { return (y * D + z) * W + x; };

  /* --- dirty tracking: chunk + seam neighbors + diagonal insurance --- */
  World.prototype.markDirty = function (x, z) {
    x = x | 0; z = z | 0;
    var d = this.dirty;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      var cx = x >> 4, cz = z >> 4;
      d.add(cz * CX + cx);
      var lx = x & 15, lz = z & 15;
      var exL = lx === 0, exR = lx === 15, ezL = lz === 0, ezR = lz === 15;
      if (exL && cx > 0) d.add(cz * CX + cx - 1);
      if (exR && cx < CX - 1) d.add(cz * CX + cx + 1);
      if (ezL && cz > 0) d.add((cz - 1) * CX + cx);
      if (ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx);
      if ((exL || exR) && (ezL || ezR)) {   // corner touch: diagonal chunk too
        if (exL && cx > 0 && ezL && cz > 0) d.add((cz - 1) * CX + cx - 1);
        if (exL && cx > 0 && ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx - 1);
        if (exR && cx < CX - 1 && ezL && cz > 0) d.add((cz - 1) * CX + cx + 1);
        if (exR && cx < CX - 1 && ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx + 1);
      }
      return;
    }
    /* overworld chunk: string key "cx,cz"; seams + diagonals included so
       meshing across chunk borders never cracks */
    var fcx = Math.floor(x / 16), fcz = Math.floor(z / 16);
    d.add(ck(fcx, fcz));
    var flx = x - fcx * 16, flz = z - fcz * 16;
    if (flx === 0) d.add(ck(fcx - 1, fcz));
    if (flx === 15) d.add(ck(fcx + 1, fcz));
    if (flz === 0) d.add(ck(fcx, fcz - 1));
    if (flz === 15) d.add(ck(fcx, fcz + 1));
    if ((flx === 0 || flx === 15) && (flz === 0 || flz === 15)) {
      d.add(ck(fcx + (flx === 0 ? -1 : 1), fcz + (flz === 0 ? -1 : 1)));
    }
  };

  /* --- batched editing with exact undo (valley + overworld) --- */
  World.prototype.beginEdit = function () {
    if (!this._eIdx) { this._eIdx = new Int32Array(4096); this._eVal = new Uint8Array(4096); }
    this._eN = 0;
    if (!this._eFar) this._eFar = [];
    this._eFar.length = 0;
  };

  World.prototype.carveSphere = function (cx, cy, cz, r) {
    if (!this._eIdx) this.beginEdit();
    var before = this._eN;
    var data = this.data;
    var r2 = r * r;
    var x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
    var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r));
    var z0 = Math.floor(cz - r), z1 = Math.ceil(cz + r);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        var dz = z + 0.5 - cz;
        for (var x = x0; x <= x1; x++) {
          var dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy + dz * dz > r2) continue;
          if (this.isFar(x, z)) {
            /* overworld chunk: read/set through the chunk cache; the OLD
               value is logged for exact undo + persistence across unload */
            var f = this.get(x, y, z);
            if (f === 0) continue;
            this.set(x, y, z, 0);
            this._eFar.push({ x: x, y: y, z: z, old: f });
            this.markDirty(x, z);
            continue;
          }
          var i = (y * D + z) * W + x;
          var v = data[i];
          if (v === 0) continue;
          if (this._eN === this._eIdx.length) {          // grow, never over-shrink later
            var ni = new Int32Array(this._eIdx.length * 2);
            ni.set(this._eIdx); this._eIdx = ni;
            var nv = new Uint8Array(this._eVal.length * 2);
            nv.set(this._eVal); this._eVal = nv;
          }
          this._eIdx[this._eN] = i;
          this._eVal[this._eN] = v;
          this._eN++;
          data[i] = 0;
          this.markDirty(x, z);
        }
      }
    }
    return (this._eN - before) + this._eFar.length;
  };

  /* Commit the open batch; returns number of voxels changed. Far-chunk edits
     also go into the persistent sparse edit log. */
  World.prototype.endEdit = function () {
    var far = this._eFar || [];
    if (!this._eIdx || (this._eN === 0 && far.length === 0)) {
      this._eIdx = null; this._eVal = null; this._eN = 0;
      if (this._eFar) this._eFar.length = 0;
      return 0;
    }
    this._undoStack.push({
      idx: this._eIdx ? this._eIdx.slice(0, this._eN) : [],
      val: this._eVal ? this._eVal.slice(0, this._eN) : [],
      far: far.slice()
    });
    for (var k = 0; k < far.length; k++) {
      this._logEdit(far[k].x, far[k].y, far[k].z, far[k].old);
    }
    var n = this._eN + far.length;
    this._eIdx = null; this._eVal = null; this._eN = 0;   // drop scratch capacity
    if (this._eFar) this._eFar.length = 0;
    return n;
  };

  /* Undo the most recent batch exactly; returns voxels restored (0 if empty).
     Far-chunk batches restore through the chunk cache and drop their sparse
     log entries so regeneration matches the pre-carve state. */
  World.prototype.undo = function () {
    var b = this._undoStack.pop();
    if (!b) return 0;
    var data = this.data;
    for (var k = 0; k < b.idx.length; k++) {
      var i = b.idx[k];
      data[i] = b.val[k];
      this.markDirty(i % W, ((i / W) | 0) % D);
    }
    for (var f = 0; f < b.far.length; f++) {
      var e = b.far[f];
      this.set(e.x, e.y, e.z, e.old);
      var key = uk(e.x, e.y, e.z);
      /* the log holds the pre-carve value; if no newer edit superseded it,
         removing the entry restores the pristine generated column */
      if (this._edits.get(key) === e.old) this._edits.delete(key);
      this.markDirty(e.x, e.z);
    }
    return b.idx.length + b.far.length;
  };

  World.prototype.undoDepth = function () { return this._undoStack.length; };

  AW.world = {
    World: World,
    W: W, H: H, D: D, CS: CS, CX: CX, CZ: CZ, VOX: VOX, SEED: SEED, WL: WL,
    AIR: AIR, GRASS: GRASS, DIRT: DIRT, ROCK: ROCK, SAND: SAND,
    CREAM: CREAM, ROOF: ROOF, GOLD: GOLD, SCARLET: SCARLET, AMBER: AMBER,
    PINE: PINE, TRUNK: TRUNK, MAPLE: MAPLE, MEADOW: MEADOW, TIMBER: TIMBER, THATCH: THATCH
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
    this.seed = (seed === undefined) ? SEED : (seed | 0);
    this.W = W; this.H = H; this.D = D; this.CS = CS; this.CX = CX; this.CZ = CZ;
    this.VOX = VOX; this.WL = WL;
    this.eyeHeight = 1.5;            /* meters: normal human eye above the feet */
    this.data = new Uint8Array(W * H * D);
    this.dirty = new Set();          // chunk keys cz*CX+cx awaiting remesh
    this._undoStack = [];
    this._eIdx = null; this._eVal = null; this._eN = 0;
    this._eFar = null;
    /* ---- infinite overworld streaming state ----
       Chunks outside the 480x320 valley are generated lazily from the seed
       (column generator: terrain height + biomes + trees + settlements).
       Generated chunks are cached with a bounded residency; evicted chunks
       are regenerated identically from the seed (deterministic), EXCEPT
       player edits, which are persisted separately as a sparse voxel log so
       carving survives unload/reload and undo. */
    this._streaming = true;
    this._chunks = new Map();        // "cx,cz" -> Uint8Array(16*CH*16)
    this._lru = [];                  // residency order, most recent last
    this._chunkBudget = 600;         // hard cap on resident chunk arrays
    this._edits = new Map();         // "x,y,z" -> voxel value (sparse log)
    this._undoStack = [];            // each entry: array of {i,x,y,z,old}
    this._gen();
  }

  /* Lake cross-section at column x: centerline zc and half-width hw. */
  World.prototype.lakeAt = function (x) {
    var t = clamp((x - W * 0.10) / (W * 0.80), 0, 1);
    var taper = Math.pow(Math.max(Math.sin(Math.PI * t), 0), 0.55);
    var s = this.seed;
    var zc = D * 0.45 + (N.fbm(x * 0.006, 3.7, s ^ 0x51A3, 3) - 0.5) * 26;
    var hw = D * 0.135 * taper + (N.fbm(x * 0.014, 9.1, s ^ 0x9E37, 2) - 0.5) * 10 * taper;
    return { zc: zc, hw: hw, taper: taper };
  };

  World.prototype._gen = function () {
    var s = this.seed, data = this.data, x, y, z, i;

    /* --- footpath: south overlook -> water's edge (downhill) --- */
    var ox = Math.round(W * 0.62), oz = Math.round(D * 0.86);
    var lkO = this.lakeAt(ox);
    var zEdge = lkO.zc + lkO.hw * 0.55 + 3;
    var path = [];
    var STEPS = 48;
    for (var k = 0; k <= STEPS; k++) {
      var st = k / STEPS;
      path.push({
        x: ox + Math.sin(st * Math.PI) * 12,
        z: oz + (zEdge - oz) * st,
        y: (WL + 15) * (1 - smoothstep(0, 1, st)) + (WL + 1) * smoothstep(0, 1, st)
      });
    }
    this.path = path;
    this.overlook = { x: ox, z: oz };

    /* --- terraced headland on far (north) shore, across the lake --- */
    var hx = Math.round(W * 0.50);
    var lkH = this.lakeAt(hx);
    var hz = lkH.zc - lkH.hw * 0.25;             // juts into the lake
    var hdRx = W * 0.085, hdRz = D * 0.17;
    this.headland = { x: hx, z: Math.round(hz), rx: hdRx, rz: hdRz, top: WL + 30 };

    /* --- reserved level bridge route: two flat landing platforms --- */
    var bx = Math.round(W * 0.31);
    var lkB = this.lakeAt(bx);
    var platY = WL + 5;
    var pNz = Math.round(lkB.zc - lkB.hw * 0.45 - 10);  // north (far shore)
    var pSz = Math.round(lkB.zc + lkB.hw * 0.45 + 10);  // south (near shore)
    var platR = 9;
    this.bridge = { x: bx, y: platY, z0: pNz, z1: pSz, halfWidth: 5, radius: platR };

    /* bake the valley base-height field ONCE (identical math to the column
       loop below); the infinite overworld's heightAt() consults this field
       inside the valley so the starting region never shifts. */
    var path2 = this.path, ox2 = this.overlook.x, oz2 = this.overlook.z;
    var hx2 = this.headland.x, hz2 = this.headland.z;
    var hdRx2 = this.headland.rx, hdRz2 = this.headland.rz;
    this._bakeBase();
    /* the valley column loop now reads heights from the baked base field
       (one source of truth); sculptors may still modify `data` afterwards. */
    for (x = 0; x < W; x++) {
      for (z = 0; z < D; z++) {
        var h = this.baseH[z * W + x];
        for (y = 0; y <= h; y++) {
          var m;
          if (y === h) m = (h <= WL + 1) ? SAND : GRASS;
          else if (y >= h - 2) m = DIRT;
          else m = ROCK;
          data[(y * D + z) * W + x] = m;
        }
      }
    }

    var deadCodeSkip = true;
    for (x = 0; x < W && !deadCodeSkip; x++) {
      var lk = this.lakeAt(x);
      for (z = 0; z < D; z++) {
        var dz = Math.abs(z - lk.zc);
        var shore = smoothstep(lk.hw * 0.55, lk.hw * 0.55 + 12, dz);
        var bank = smoothstep(D * 0.22, D * 0.47, Math.abs(z - D * 0.42));
        var hills = WL + 3 + 10 * N.fbm(x * 0.008, z * 0.008, s, 4)
          + 30 * bank * bank * (0.55 + 0.45 * N.fbm(x * 0.004 + 11, z * 0.004 - 7, s ^ 0x2C9D, 2));
        var h = (WL - 7) + (hills - (WL - 7)) * shore;   // lake basin floor

        /* headland: terraced raise (5-voxel steps), steepest at the rim */
        var hdx = (x - hx) / hdRx, hdz = (z - hz) / hdRz;
        var hm = 1 - Math.sqrt(hdx * hdx + hdz * hdz);
        if (hm > 0) {
          var terr = Math.round(30 * Math.pow(hm, 1.1) / 5) * 5;
          var hh = WL + terr * smoothstep(0, 0.15, hm);
          if (hh > h) h = hh;
        }

        /* south overlook bump with a flat summit, carved into a launch pad
           that looks straight across the lake at the citadel headland */
        var odx = x - ox, odz = z - oz;
        var od = Math.sqrt(odx * odx + odz * odz);
        if (od < 18) {
          /* promenade cut running from the summit toward the headland so the
             overlook frames the citadel and stays clear of flora */
          var pvx = x - ox, pvz = z - oz;
          var pl = Math.sqrt(pvx * pvx + pvz * pvz);
          var side = Math.abs(-pvx * 0.72 + pvz * 0.69);   /* perp dist to vista line */
          if (side < 9 && pl > 4) {
            var cut = 26 * smoothstep(9, 3, side) * smoothstep(18, 8, pl);
            if (h - cut > WL + 9) h -= cut;
          }
          var ov = 16 * Math.pow(clamp(1 - od / 18, 0, 1), 1.3);
          if (WL + ov > h) h = WL + ov;
          if (od < 5 && WL + 14 > h) h = WL + 14;
        }

        /* stage-2 approach ramp: broad graded shoulder off the south bank so
           the citadel clears the skyline from the overlook */
        var rvx = x - 276, rvz = z - 208;
        var rl = Math.sqrt(rvx * rvx + rvz * rvz);
        if (rl < 52) {
          var rampY = WL + 14 + 14 * smoothstep(0, 46, rl);
          var rw = smoothstep(52, 34, rl);
          h += (rampY - h) * rw * 0.9;
        }

        /* footpath: blend terrain toward the descending path grade */
        var bd = 1e9, bI = 0;
        for (k = 0; k < path.length; k++) {
          var px = path[k].x - x, pz = path[k].z - z;
          var d2 = px * px + pz * pz;
          if (d2 < bd) { bd = d2; bI = k; }
        }
        bd = Math.sqrt(bd);
        if (bd < 5) {
          var pw = smoothstep(5, 1.5, bd);
          h += (path[bI].y - h) * pw;
        }

        /* bridge landing platforms: flat discs at platY */
        var b1x = x - bx, b1z = z - pNz, d1 = Math.sqrt(b1x * b1x + b1z * b1z);
        if (d1 < platR) { var w1 = smoothstep(platR, platR - 4, d1); h += (platY - h) * w1; }
        var b2x = x - bx, b2z = z - pSz, d2b = Math.sqrt(b2x * b2x + b2z * b2z);
        if (d2b < platR) { var w2 = smoothstep(platR, platR - 4, d2b); h += (platY - h) * w2; }

        h = clamp(Math.round(h), 1, H - 8);

        for (y = 0; y <= h; y++) {
          var m;
          if (y === h) m = (h <= WL + 1) ? SAND : GRASS;
          else if (y >= h - 2) m = DIRT;
          else m = ROCK;
          data[(y * D + z) * W + x] = m;
        }
      }
    }

    /* safe spawn: flat overlook summit, air above, solid below */
    var top = 0;
    for (y = H - 1; y >= 0; y--) {
      if (data[(y * D + oz) * W + ox]) { top = y; break; }
    }
    this.spawn = { x: ox + 0.5, y: top + 1, z: oz + 0.5 };
    for (var dy = 1; dy <= 3; dy++) {
      data[((top + dy) * D + oz) * W + ox] = AIR;   // guarantee head clearance
    }
    if (top < WL + 1) this.spawn.y = WL + 2;        // never spawn inside the lake

    /* stage 2 sculptors (these modules load before the first World is built) */
    if (AW.citadel && AW.citadel.build) AW.citadel.build(this);
    if (AW.bridgeWorks && AW.bridgeWorks.build) AW.bridgeWorks.build(this);
    if (AW.flora && AW.flora.build) AW.flora.build(this);
    /* foreground art pass: reflecting bay + arched stone crossing + edge foliage */
    if (AW.bay && AW.bay.build) AW.bay.build(this);

    /* ---- the poster overlook: a dedicated scenic vantage ----
       The old spawn stood in a dip flanked by 46-51 voxel ridges that filled
       the whole view cone. This carves a clean high pad on the south-east
       bank with a real graded ramp down to the shore, then records the exact
       eye position + gaze the host uses for the opening frame: the full
       castle sits just left of centre, its lake and bridge spread below,
       roofs unclipped and plenty of sky above. The existing `spawn` field is
       left untouched so the reset/walk tests keep their footing. */
    this.sculptOverlook();
  };

  /* Raise a flat scenic pad on the south-east bank with a sloped descent, and
     record the poster camera framing (eye meters + lookAt meters). Deterministic. */
  World.prototype.sculptOverlook = function () {
    var M = this, H = M.H, data = M.data;
    var ox = 280, oz = 292;                 /* pad centre (voxels), SE bank */
    var top = M.surfaceY(ox, oz);
    var padY = Math.max(top, M.WL + 30);    /* raised so the eye clears every ridge */
    var PADR = 6;
    function put(x, y, z, m) {
      x = x | 0; y = y | 0; z = z | 0;
      if (x < 0 || z < 0 || x >= M.W || z >= M.D || y < 0 || y >= H) return;
      data[(y * M.D + z) * M.W + x] = m;
    }
    /* flat pad: column graded to padY with a grass cap over rock fill */
    function grade(x, z, y) {
      var t = M.surfaceY(x, z), yy;
      if (t > y) { for (yy = t; yy > y; yy--) put(x, yy, z, 0); }
      else {
        for (yy = t + 1; yy < y - 1; yy++) put(x, yy, z, M.ROCK);
        for (yy = Math.max(t + 1, y - 1); yy <= y; yy++) put(x, yy, z, M.GRASS);
      }
      put(x, y, z, M.GRASS);
    }
    var x0, z0, x1, z1, r2 = PADR * PADR;
    x0 = ox - PADR; x1 = ox + PADR; z0 = oz - PADR; z1 = oz + PADR;
    for (var z = z0; z <= z1; z++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - ox, dz = z - oz;
        if (dx * dx + dz * dz > r2) continue;
        grade(x, z, padY);
      }
    }
    /* real sloped ramp: a graded ribbon descending south from the pad edge */
    var rampEndY = M.surfaceY(ox, oz + 26);
    if (rampEndY > padY) rampEndY = padY;    /* never climb; only descend */
    var RSTEPS = 26;
    for (var s = 0; s <= RSTEPS; s++) {
      var t = s / RSTEPS;
      var ry = Math.round(padY + (rampEndY - padY) * smoothstep(0, 1, t));
      var rz = oz + PADR - 2 + Math.round(t * 26);
      for (var wv = -2; wv <= 2; wv++) grade(ox + wv, rz + wv, ry);
    }
    /* head clearance above the pad so the eye is never inside a voxel */
    for (var dy = 1; dy <= 4; dy++) {
      for (var zz = oz - PADR; zz <= oz + PADR; zz++) {
        for (var xx = ox - PADR; xx <= ox + PADR; xx++) {
          var ddx = xx - ox, ddz = zz - oz;
          if (ddx * ddx + ddz * ddz > r2) continue;
          put(xx, padY + dy, zz, 0);
        }
      }
    }
    /* ---- record the poster framing (meters, for the host camera) ---- */
    var eyeY = (padY + 1) * M.VOX + M.eyeHeight;   /* normal human eye above the pad */
    /* gaze at the citadel's lower-midsection, biased so the castle sits just
       left of centre: aim a little right + lower of the keep, slightly down.
       world.test.js loads world.js WITHOUT the sculptors, so fall back to the
       headland centre when the citadel is not yet built. */
    var cd = M.citadel || null;
    var aim = cd ? {
      x: (cd.keep.x + 9) * M.VOX,
      y: (cd.base + 16) * M.VOX,
      z: (cd.gate.z + 4) * M.VOX
    } : {
      x: M.headland.x * M.VOX,
      y: (M.WL + 34) * M.VOX,
      z: M.headland.z * M.VOX
    };
    var fovRad = 74 * Math.PI / 180;             /* widened: full roofs + sky */
    var yaw = Math.atan2(-(aim.x - ox * M.VOX), -(aim.z - oz * M.VOX));
    M.overlookView = {
      x: ox, z: oz, padY: padY,
      eye: { x: (ox + 0.5) * M.VOX, y: eyeY, z: (oz + 0.5) * M.VOX },
      aim: aim, yaw: yaw, fov: fovRad
    };
    /* mark the edited columns for remesh */
    for (var mzz = z0 - 2; mzz <= z1 + 28; mzz += 1) {
      for (var mxx = x0 - 2; mxx <= x1 + 2; mxx += 1) M.markDirty(mxx, mzz);
    }
  };

  /* topmost solid voxel y in a column (0 if none) - used by the sculptors */
  World.prototype.surfaceY = function (x, z) {
    x = x | 0; z = z | 0;
    if (this.isFar(x, z)) {
      /* streamed chunk: scan the generated column */
      var cf = this.get(x, CH - 1, z);
      if (cf) {
        var yf = CH - 1;
        while (yf > 0 && this.get(x, yf, z) === 0) yf--;
        return this.get(x, yf, z) ? yf : 0;
      }
      for (var yf2 = CH - 1; yf2 >= 0; yf2--) if (this.get(x, yf2, z)) return yf2;
      return 0;
    }
    if (x < 0) x = 0; if (x >= W) x = W - 1;
    if (z < 0) z = 0; if (z >= D) z = D - 1;
    for (var y = this.H - 1; y >= 0; y--) if (this.data[(y * this.D + z) * this.W + x]) return y;
    return 0;
  };

  /* ---- infinite overworld: chunk storage, seed-driven generation ---- */
  var CH = H;                        /* per-chunk column height (voxels) */

  /* chunk key helpers: cx,cz may be ANY integers incl. negative */
  function ck(cx, cz) { return cx + ',' + cz; }
  function uk(x, y, z) { return x + ',' + y + ',' + z; }

  /* ---- biome at (x,z): 0 plains, 1 forest, 2 highlands, 3 desert.
     Pure function of seed + world coords: identical on every generate. ---- */
  World.prototype.biomeAt = function (x, z) {
    var s = this.seed;
    var t = N.fbm(x * 0.0035, z * 0.0035, s ^ 0xB1E9, 3);   // temperature-ish
    var m = N.fbm(x * 0.0028 + 41, z * 0.0028 - 17, s ^ 0xC4CE, 3); // moisture
    var el = this.heightAt(x, z);
    if (el > WL + 34) return 2;                    // highlands
    if (t > 0.62 && m < 0.45) return 3;            // desert
    if (m > 0.52) return 1;                        // forest
    return 0;                                      // plains
  };

  /* terrain height at column (x,z): valley interior returns the baked base
     height so the starting region never shifts; outside, seed-driven
     elevation with varied biomes. Deterministic incl. negative coords. */
  World.prototype.heightAt = function (x, z) {
    var s = this.seed;
    var base;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      base = this.baseH[(z * W + x)];              // baked valley column
    } else {
      /* rolling hills + occasional ridges; lake-basin floor continues the
         valley's low ground so water edges stay navigable */
      var hills = 12 * N.fbm(x * 0.009, z * 0.009, s ^ 0x77A1, 4);
      var ridge = 34 * Math.pow(N.fbm(x * 0.0032 - 9, z * 0.0032 + 3, s ^ 0x3F0D, 2), 2.2);
      var detail = 5 * N.noise2(x * 0.05, z * 0.05, s ^ 0x1234);
      base = WL - 2 + hills + ridge + detail;
      /* feather into the valley across a 24-voxel border so the transition
         is navigable slopes, not cliffs */
      var dxo = x < 0 ? x : (x >= W ? x - (W - 1) : 0);
      var dzo = z < 0 ? z : (z >= D ? z - (D - 1) : 0);
      var edge = Math.sqrt(dxo * dxo + dzo * dzo);
      var valleyEdge = this.baseH[
        (clamp(z, 0, D - 1) * W + clamp(x, 0, W - 1))];
      base = base + (valleyEdge - base) * smoothstep(0, 24, edge === 0 ? 99 : edge);
    }
    return Math.round(clamp(base, 1, H - 6));
  };

  /* bake the valley base heights once (same loop the generator would do) so
     heightAt can consult them cheaply. Deterministic, seed only. */
  World.prototype._bakeBase = function () {
    var s = this.seed;
    var baseH = new Int16Array(W * D);
    var path = this.path, ox = this.overlook.x, oz = this.overlook.z;
    var hx = this.headland.x, hz = this.headland.z;
    var hdRx = this.headland.rx, hdRz = this.headland.rz;
    var bx = this.bridge.x, platY = this.bridge.y;
    var pNz = this.bridge.z0, pSz = this.bridge.z1, platR = this.bridge.radius;
    for (var z = 0; z < D; z++) {
      for (var x = 0; x < W; x++) {
        var lk = this.lakeAt(x);
        var dz = Math.abs(z - lk.zc);
        var shore = smoothstep(lk.hw * 0.55, lk.hw * 0.55 + 12, dz);
        var bank = smoothstep(D * 0.22, D * 0.47, Math.abs(z - D * 0.42));
        var hills = WL + 3 + 10 * N.fbm(x * 0.008, z * 0.008, s, 4)
          + 30 * bank * bank * (0.55 + 0.45 * N.fbm(x * 0.004 + 11, z * 0.004 - 7, s ^ 0x2C9D, 2));
        var h = (WL - 7) + (hills - (WL - 7)) * shore;
        var hdx = (x - hx) / hdRx, hdz = (z - hz) / hdRz;
        var hm = 1 - Math.sqrt(hdx * hdx + hdz * hdz);
        if (hm > 0) {
          var terr = Math.round(30 * Math.pow(hm, 1.1) / 5) * 5;
          var hh = WL + terr * smoothstep(0, 0.15, hm);
          if (hh > h) h = hh;
        }
        var odx = x - ox, odz = z - oz;
        var od = Math.sqrt(odx * odx + odz * odz);
        if (od < 18) {
          var pl = od;
          var side = Math.abs(-odx * 0.72 + odz * 0.69);
          if (side < 9 && pl > 4) {
            var cut = 26 * smoothstep(9, 3, side) * smoothstep(18, 8, pl);
            if (h - cut > WL + 9) h -= cut;
          }
          var ov = 16 * Math.pow(clamp(1 - od / 18, 0, 1), 1.3);
          if (WL + ov > h) h = WL + ov;
          if (od < 5 && WL + 14 > h) h = WL + 14;
        }
        var rvx = x - 276, rvz = z - 208;
        var rl = Math.sqrt(rvx * rvx + rvz * rvz);
        if (rl < 52) {
          var rampY = WL + 14 + 14 * smoothstep(0, 46, rl);
          var rw = smoothstep(52, 34, rl);
          h += (rampY - h) * rw * 0.9;
        }
        var bd = 1e9, bI = 0;
        for (var k = 0; k < path.length; k++) {
          var px = path[k].x - x, pz = path[k].z - z;
          var d2 = px * px + pz * pz;
          if (d2 < bd) { bd = d2; bI = k; }
        }
        bd = Math.sqrt(bd);
        if (bd < 5) {
          var pw = smoothstep(5, 1.5, bd);
          h += (path[bI].y - h) * pw;
        }
        var b1x = x - bx, b1z = z - pNz, d1 = Math.sqrt(b1x * b1x + b1z * b1z);
        if (d1 < platR) { var w1 = smoothstep(platR, platR - 4, d1); h += (platY - h) * w1; }
        var b2x = x - bx, b2z = z - pSz, d2b = Math.sqrt(b2x * b2x + b2z * b2z);
        if (d2b < platR) { var w2 = smoothstep(platR, platR - 4, d2b); h += (platY - h) * w2; }
        baseH[z * W + x] = Math.round(clamp(h, 1, H - 8));
      }
    }
    this.baseH = baseH;
  };

  /* ---- surface decoration for one column: trees / settlements ---- */
  World.prototype._decorate = function (data, lx, lz, h, biome, wx, wz) {
    var s = this.seed, y;
    if (biome === 3 && h <= WL + 1) {              /* desert floor near water */
      for (y = h; y > h - 2 && y >= 0; y--) if (y >= 0) data[(y * CH + lz) * 16 + lx] = SAND;
    }
    var r = N.hash2(wx * 3 + 101, wz * 5 + (biome * 7919));
    if (h > WL + 1) {                              /* never root underwater */
      if (biome === 1 && r < 0.16) {               /* forest: tree */
        var th = 5 + Math.floor(N.hash2(wx, wz) * 4);
        for (y = 1; y <= th; y++) {
          if (h + y < CH) data[(h + y) * CH * 16 + lz * 16 + lx] = TRUNK;
        }
        var cr = 2 + (r * 100 % 1 | 0) % 2;        /* 2..3 canopy */
        for (var cy = -1; cy <= 1; cy++) {
          for (var cxx = -cr; cxx <= cr; cxx++) {
            for (var cz2 = -cr; cz2 <= cr; cz2++) {
              if (Math.abs(cxx) + Math.abs(cz2) + Math.abs(cy) * 2 > cr + 1) continue;
              var ax = lx + cxx, az2 = lz + cz2, ay = h + th + cy;
              if (ax < 0 || ax > 15 || az2 < 0 || az2 > 15 || ay < 0 || ay >= CH) continue;
              var ii = (ay * CH + az2) * 16 + ax;
              if (data[ii] === 0) data[ii] = (biome === 1 && N.hash2(wx + cy, wz - cxx) < 0.35) ? MAPLE : PINE;
            }
          }
        }
      } else if (biome === 0 && r < 0.05) {        /* plains: lone maple */
        for (y = 1; y <= 5; y++) if (h + y < CH) data[(h + y) * CH * 16 + lz * 16 + lx] = TRUNK;
        for (var cy2 = -1; cy2 <= 1; cy2++) {
          for (var ax2 = -1; ax2 <= 1; ax2++) {
            var bx2 = lx + ax2, bz2 = lz + cy2, by = h + 6 + cy2;
            if (bx2 < 0 || bx2 > 15 || bz2 < 0 || bz2 > 15 || by >= CH) continue;
            if (data[(by * CH + bz2) * 16 + bx2] === 0) data[(by * CH + bz2) * 16 + bx2] = MAPLE;
          }
        }
      }
    }
    /* occasional settlement: rare, only on flat-ish ground above water */
    var sr = N.hash2(wx >> 2, wz >> 2);
    if (sr < 0.035 && h > WL + 2 && h < H - 20 &&
      ((wx & 3) === 1 && (wz & 3) === 1)) {
      var hh2 = N.hash2((wx >> 2) * 7, (wz >> 2) * 11);
      var wh = 4 + Math.floor(hh2 * 3);
      for (var wx2 = 0; wx2 <= 4; wx2++) {
        for (var wz2 = 0; wz2 <= 4; wz2++) {
          var px2 = lx - 2 + wx2, pz2 = lz - 2 + wz2;
          if (px2 < 0 || px2 > 15 || pz2 < 0 || pz2 > 15) continue;
          var gi = (h * CH + pz2) * 16 + px2;
          data[gi] = TIMBER;                        /* flat floor pad */
          for (y = 1; y <= wh; y++) {
            var edge = (wx2 === 0 || wx2 === 4 || wz2 === 0 || wz2 === 4);
            if (edge) data[((h + y) * CH + pz2) * 16 + px2] = TIMBER;
          }
          data[((h + wh + 1) * CH + pz2) * 16 + px2] = THATCH;  /* roof */
        }
      }
      /* doorway so interiors are reachable */
      var dxx = clamp(lx - 2, 0, 15), dzz = clamp(lz, 0, 15);
      data[((h + 1) * CH + dzz) * 16 + dxx] = 0;
      data[((h + 2) * CH + dzz) * 16 + dxx] = 0;
    }
  };

  /* generate (or fetch) chunk (cx,cz); bounded LRU residency */
  World.prototype.getChunk = function (cx, cz) {
    var key = ck(cx, cz);
    var c = this._chunks.get(key);
    if (c) { this._touch(key); return c; }
    c = new Uint8Array(16 * CH * 16);
    var x0 = cx * 16, z0 = cz * 16, lx, lz;
    for (lz = 0; lz < 16; lz++) {
      for (lx = 0; lx < 16; lx++) {
        var wx = x0 + lx, wz = z0 + lz;
        var inside = (wx >= 0 && wx < W && wz >= 0 && wz < D);
        var h, biome;
        if (inside) {
          h = this.heightAt(wx, wz);
          biome = -1;                    /* valley: plain terrain, no decor */
        } else {
          h = this.heightAt(wx, wz);
          biome = this.biomeAt(wx, wz);
        }
        for (var y = 0; y <= h && y < CH; y++) {
          var m;
          if (biome === 3) {
            m = (y === h) ? SAND : (y >= h - 2 ? SAND : ROCK);
          } else {
            if (y === h) m = (h <= WL + 1) ? SAND : (biome === 2 && h > WL + 26 ? ROCK : GRASS);
            else if (y >= h - 2) m = DIRT;
            else m = ROCK;
          }
          c[(y * CH + lz) * 16 + lx] = m;
        }
        if (!inside) this._decorate(c, lx, lz, h, biome, wx, wz);
      }
    }
    /* replay persisted player edits that fall in this chunk */
    this._applyEditsToChunk(c, cx, cz);
    this._chunks.set(key, c);
    this._touch(key);
    /* bounded residency: evict the least-recently-used beyond budget */
    while (this._lru.length > this._chunkBudget) {
      var oldKey = this._lru.shift();
      if (oldKey !== key) this._chunks.delete(oldKey);
    }
    return c;
  };

  World.prototype._touch = function (key) {
    var i = this._lru.indexOf(key);
    if (i >= 0) this._lru.splice(i, 1);
    this._lru.push(key);
  };

  World.prototype._applyEditsToChunk = function (c, cx, cz) {
    if (this._edits.size === 0) return;
    var x0 = cx * 16, z0 = cz * 16;
    this._edits.forEach(function (v, k) {
      var p = k.split(',');
      var x = +p[0], y = +p[1], z = +p[2];
      var lx = x - x0, lz = z - z0;
      if (lx >= 0 && lx < 16 && lz >= 0 && lz < 16 && y >= 0 && y < CH) {
        c[(y * CH + lz) * 16 + lx] = v;
      }
    });
  };

  /* drop resident chunks (optionally only far ones); edits persist in log */
  World.prototype.unloadChunks = function (keepCcx, keepCcz, keepR) {
    var dropped = 0;
    this._chunks.forEach(function (c, key) {
      var p = key.split(','), cx = +p[0], cz = +p[1];
      if (keepCcx !== undefined) {
        if (Math.abs(cx - keepCcx) <= keepR && Math.abs(cz - keepCcz) <= keepR) return;
      }
      this._chunks.delete(key);
      dropped++;
    }, this);
    this._lru = this._lru.filter(function (k) { return this._chunks.has(k); }, this);
    return dropped;
  };

  World.prototype.chunkCount = function () { return this._chunks.size; };
  World.prototype.editCount = function () { return this._edits.size; };

  /* ---- accessors ---- */
  World.prototype.get = function (x, y, z) {
    if (y < 0) return ROCK;              // bedrock below world
    if (y >= CH) return AIR;
    x = x | 0; z = z | 0; y = y | 0;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      return this.data[(y * D + z) * W + x];
    }
    var cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    var c = this._chunks.get(ck(cx, cz));
    if (!c) c = this.getChunk(cx, cz);   /* load-on-read: no falling into
                                            unloaded space, ever */
    return c[(y * CH + (z - cz * 16)) * 16 + (x - cx * 16)];
  };

  World.prototype.set = function (x, y, z, m) {
    x = x | 0; y = y | 0; z = z | 0;
    if (y < 0 || y >= CH) return false;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      this.data[(y * D + z) * W + x] = m;
    } else {
      var cx = Math.floor(x / 16), cz = Math.floor(z / 16);
      var c = this.getChunk(cx, cz);
      c[(y * CH + (z - cz * 16)) * 16 + (x - cx * 16)] = m;
    }
    return true;
  };

  /* record one voxel edit in the persistent sparse log */
  World.prototype._logEdit = function (x, y, z, oldVal) {
    this._edits.set(uk(x, y, z), oldVal);
  };

  World.prototype.idx = function (x, y, z) { return (y * D + z) * W + x; };

  /* --- dirty tracking: chunk + seam neighbors + diagonal insurance --- */
  World.prototype.markDirty = function (x, z) {
    x = x | 0; z = z | 0;
    var d = this.dirty;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      var cx = x >> 4, cz = z >> 4;
      d.add(cz * CX + cx);
      var lx = x & 15, lz = z & 15;
      var exL = lx === 0, exR = lx === 15, ezL = lz === 0, ezR = lz === 15;
      if (exL && cx > 0) d.add(cz * CX + cx - 1);
      if (exR && cx < CX - 1) d.add(cz * CX + cx + 1);
      if (ezL && cz > 0) d.add((cz - 1) * CX + cx);
      if (ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx);
      if ((exL || exR) && (ezL || ezR)) {   // corner touch: diagonal chunk too
        if (exL && cx > 0 && ezL && cz > 0) d.add((cz - 1) * CX + cx - 1);
        if (exL && cx > 0 && ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx - 1);
        if (exR && cx < CX - 1 && ezL && cz > 0) d.add((cz - 1) * CX + cx + 1);
        if (exR && cx < CX - 1 && ezR && cz < CZ - 1) d.add((cz + 1) * CX + cx + 1);
      }
      return;
    }
    /* overworld chunk: "cx,cz" key; seams + diagonals included so meshing
       across chunk borders never cracks */
    var fcx = Math.floor(x / 16), fcz = Math.floor(z / 16);
    d.add(ck(fcx, fcz));
    var flx = x - fcx * 16, flz = z - fcz * 16;
    if (flx === 0) d.add(ck(fcx - 1, fcz));
    if (flx === 15) d.add(ck(fcx + 1, fcz));
    if (flz === 0) d.add(ck(fcx, fcz - 1));
    if (flz === 15) d.add(ck(fcx, fcz + 1));
    if ((flx === 0 || flx === 15) && (flz === 0 || flz === 15)) {
      d.add(ck(fcx + (flx === 0 ? -1 : 1), fcz + (flz === 0 ? -1 : 1)));
    }
  };

  /* true when the (possibly negative) column is a streamed overworld chunk */
  World.prototype.isFar = function (x, z) {
    return !(x >= 0 && x < W && z >= 0 && z < D);
  };

  /* --- batched editing with exact undo (valley + overworld) --- */
  World.prototype.beginEdit = function () {
    if (!this._eIdx) { this._eIdx = new Int32Array(4096); this._eVal = new Uint8Array(4096); }
    this._eN = 0;
    if (!this._eFar) this._eFar = [];
    this._eFar.length = 0;
  };

  World.prototype.carveSphere = function (cx, cy, cz, r) {
    if (!this._eIdx) this.beginEdit();
    var before = this._eN;
    var data = this.data;
    var r2 = r * r;
    var x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
    var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(CH - 1, Math.ceil(cy + r));
    var z0 = Math.floor(cz - r), z1 = Math.ceil(cz + r);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        var dz = z + 0.5 - cz;
        for (var x = x0; x <= x1; x++) {
          var dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy + dz * dz > r2) continue;
          if (this.isFar(x, z)) {
            /* overworld chunk: read/set through the chunk cache, log the old
               value for exact undo + persistence */
            var f = this.get(x, y, z);
            if (f === 0) continue;
            this.set(x, y, z, 0);
            this._eFar.push({ x: x, y: y, z: z, old: f });
            this.markDirty(x, z);
            continue;
          }
          var i = (y * D + z) * W + x;
          var v = data[i];
          if (v === 0) continue;
          if (this._eN === this._eIdx.length) {          // grow, never over-shrink later
            var ni = new Int32Array(this._eIdx.length * 2);
            ni.set(this._eIdx); this._eIdx = ni;
            var nv = new Uint8Array(this._eVal.length * 2);
            nv.set(this._eVal); this._eVal = nv;
          }
          this._eIdx[this._eN] = i;
          this._eVal[this._eN] = v;
          this._eN++;
          data[i] = 0;
          this.markDirty(x, z);
        }
      }
    }
    return (this._eN - before) + this._eFar.length;
  };

  /* Commit the open batch; returns number of voxels changed. Far-chunk edits
     go into the persistent sparse log so they survive chunk unloading. */
  World.prototype.endEdit = function () {
    var far = this._eFar || [];
    if (!this._eIdx || (this._eN === 0 && far.length === 0)) {
      this._eIdx = null; this._eVal = null; this._eN = 0;
      if (this._eFar) this._eFar.length = 0;
      return 0;
    }
    this._undoStack.push({ idx: this._eIdx ? this._eIdx.slice(0, this._eN) : [], val: this._eVal ? this._eVal.slice(0, this._eN) : [], far: far.slice() });
    for (var k = 0; k < far.length; k++) {
      this._logEdit(far[k].x, far[k].y, far[k].z, far[k].old);
    }
    var n = this._eN + far.length;
    this._eIdx = null; this._eVal = null; this._eN = 0;   // drop scratch capacity
    if (this._eFar) this._eFar.length = 0;
    return n;
  };

  /* Undo the most recent batch exactly; returns voxels restored (0 if empty). */
  World.prototype.undo = function () {
    var b = this._undoStack.pop();
    if (!b) return 0;
    var data = this.data;
    for (var k = 0; k < b.idx.length; k++) {
      var i = b.idx[k];
      data[i] = b.val[k];
      this.markDirty(i % W, ((i / W) | 0) % D);
    }
    for (var f = 0; f < b.far.length; f++) {
      var e = b.far[f];
      this.set(e.x, e.y, e.z, e.old);
      /* the edit log stores the PRE-carve value; removing the newest batch
         means dropping entries that belonged to it */
      var key = uk(e.x, e.y, e.z);
      if (this._edits.get(key) === 0) this._edits.delete(key);
      this.markDirty(e.x, e.z);
    }
    return b.idx.length + b.far.length;
  };

  World.prototype.undoDepth = function () { return this._undoStack.length; };

  AW.world = {
    World: World,
    W: W, H: H, D: D, CS: CS, CX: CX, CZ: CZ, VOX: VOX, SEED: SEED, WL: WL,
    AIR: AIR, GRASS: GRASS, DIRT: DIRT, ROCK: ROCK, SAND: SAND,
    CREAM: CREAM, ROOF: ROOF, GOLD: GOLD, SCARLET: SCARLET, AMBER: AMBER,
    PINE: PINE, TRUNK: TRUNK, MAPLE: MAPLE, MEADOW: MEADOW, TIMBER: TIMBER, THATCH: THATCH
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);