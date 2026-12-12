/* Amberwatch - world core.
   Seeded alpine valley voxel terrain: rolling green banks framing a wide,
   long central lake; a dramatic raised terraced headland on the far (north)
   shore for the castle; a south overlook with a downhill footpath to the
   water and a safe spawn; a reserved level bridge route (two flat landing
   platforms) to the far shore.
   Storage: single Uint8Array column-major-ish index (y*D+z)*W+x.
   Editing: batched sphere carving with exact undo (old voxel values stored).
   Dirty tracking: 16x16 full-height chunks, seam + diagonal neighbor marking.
   Attaches to global AW.world. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};
  var N = AW.noise;

  var W = 480, H = 144, D = 320;   // world size in voxels (stage 2: raised ceiling for the citadel silhouette)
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

  function World(seed) {
    this.seed = (seed === undefined) ? SEED : (seed | 0);
    this.W = W; this.H = H; this.D = D; this.CS = CS; this.CX = CX; this.CZ = CZ;
    this.VOX = VOX; this.WL = WL;
    this.eyeHeight = 1.5;            /* meters: normal human eye above the feet */
    this.data = new Uint8Array(W * H * D);
    this.dirty = new Set();          // chunk keys cz*CX+cx awaiting remesh
    this._undoStack = [];
    this._eIdx = null; this._eVal = null; this._eN = 0;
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

    for (x = 0; x < W; x++) {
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
    if (x < 0) x = 0; if (x >= W) x = W - 1;
    if (z < 0) z = 0; if (z >= D) z = D - 1;
    for (var y = this.H - 1; y >= 0; y--) if (this.data[(y * this.D + z) * this.W + x]) return y;
    return 0;
  };

  /* --- accessors --- */
  World.prototype.get = function (x, y, z) {
    if (y < 0) return ROCK;              // bedrock below world
    if (y >= H) return AIR;
    if (x < 0 || x >= W || z < 0 || z >= D) return AIR;
    return this.data[(y * D + z) * W + x];
  };

  World.prototype.idx = function (x, y, z) { return (y * D + z) * W + x; };

  /* --- dirty tracking: chunk + seam neighbors + diagonal insurance --- */
  World.prototype.markDirty = function (x, z) {
    var cx = x >> 4, cz = z >> 4, d = this.dirty;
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
  };

  /* --- batched editing with exact undo --- */
  World.prototype.beginEdit = function () {
    if (!this._eIdx) { this._eIdx = new Int32Array(4096); this._eVal = new Uint8Array(4096); }
    this._eN = 0;
  };

  World.prototype.carveSphere = function (cx, cy, cz, r) {
    if (!this._eIdx) this.beginEdit();
    var before = this._eN;
    var data = this.data;
    var r2 = r * r;
    var x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r));
    var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r));
    var z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(D - 1, Math.ceil(cz + r));
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        var dz = z + 0.5 - cz;
        for (var x = x0; x <= x1; x++) {
          var dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy + dz * dz > r2) continue;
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
    return this._eN - before;
  };

  /* Commit the open batch; returns number of voxels changed. */
  World.prototype.endEdit = function () {
    if (!this._eIdx || this._eN === 0) { this._eIdx = null; this._eVal = null; this._eN = 0; return 0; }
    this._undoStack.push({ idx: this._eIdx.slice(0, this._eN), val: this._eVal.slice(0, this._eN) });
    var n = this._eN;
    this._eIdx = null; this._eVal = null; this._eN = 0;   // drop scratch capacity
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
    return b.idx.length;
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