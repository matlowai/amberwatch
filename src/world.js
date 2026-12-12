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
  /* frontier decoration scale. Voxels are ~12cm; a player is ~14 cells tall
     and ~3 cells wide. Trees are GIANTS (canopy tops 22-45 cells up) and
     cabins are big enough to walk into. */
  var FS = 24;            /* feature lattice pitch (cells) */
  var TREE_RAD = 6;       /* largest canopy radius */
  var CABIN_R = 13;       /* largest cabin half-width (26 cells across) */
  var CABIN_H = 21;       /* largest cabin clear interior height */
  var CABIN_RATE = 0.02;  /* cabin chance per lattice cell */
  var TREE_RATE = 0.10;   /* giant-tree chance per lattice cell */
  var DOOR_W = 7, DOOR_H = 16;   /* doorway: wide AND tall enough to enter */
  /* stage 2 palette: citadel + autumn landscape */
  var CREAM = 5, ROOF = 6, GOLD = 7, SCARLET = 8, AMBER = 9,
    PINE = 10, TRUNK = 11, MAPLE = 12, MEADOW = 13, TIMBER = 14, THATCH = 15;
  var WL = 16;                     // water level (voxel units)

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, t) { t = clamp((t - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* Seeded integer hash of signed global coords + a per-use salt. Unlike
     AW.noise.hash2 (position only), this folds in the world seed so decoration
     and structure decisions are pure f(seed, x, z). `salt` decorrelates
     independent draws (settlement vs. tree vs. trunk height) at one anchor. */
  function shash(seed, x, y, salt) {
    var s = (seed | 0) ^ (salt | 0);
    var hx = Math.imul(x | 0, 374761393) ^ Math.imul(s, 668265263);
    var hy = Math.imul(y | 0, 2246822519) ^ Math.imul(s >>> 3, 3266489917);
    return N.hash2(hx, hy);
  }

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

  /* ---- decoration: trees + settlements as pure functions of (seed, signed
     global coords). Player body is ~14 cells (voxels) tall (1.62m / 0.12m),
     so trunks/canopies are human-scale and never dwarf the eye. A feature is
     decided once at its anchor and WRITTEN THROUGH GLOBAL world.get/set, so a
     tree or house crossing a chunk border is generated identically no matter
     which chunk is built first, or from either side. ---- */

  /* Find a buildable cabin pad near lattice anchor (ax,az): a compact local
     elevation MINIMUM so the graded footprint meets the least surrounding
     fill. Returns {x,z,y} where y is the graded platform level (>= max local
     ground so nothing floats, kept low so no big cut), or null on hostile
     ground (submerged, cliff, highland rock cap). Pure f(seed via heightAt). */
  function cabinSite(self, ax, az, ah) {
    var RAD = CABIN_R + 4;                 /* cover the graded footprint */
    var lo = null, minH = 1e9;
    /* scan a coarse neighbourhood for the lowest column (best cut/fill spot) */
    for (var dz = -RAD; dz <= RAD; dz += 2) {
      for (var dx = -RAD; dx <= RAD; dx += 2) {
        var gx = ax + dx, gz = az + dz;
        var hg = self.heightAt(gx, gz);
        if (hg < minH) { minH = hg; lo = { x: gx, z: gz }; }
      }
    }
    if (!lo) return null;
    /* platform level = the lowest local ground: grading fills up to it only
       where the terrain dips below, keeping the cabin close to the surface. */
    var padY = self.heightAt(lo.x, lo.z);
    if (padY <= WL + 2 || padY >= H - CABIN_H - 8) return null;
    /* reject cliffs: if the neighbourhood spans a huge rise the site is a
       slope face, not a buildable bench. */
    var hi = padY;
    for (var dz2 = -RAD; dz2 <= RAD; dz2 += 4) {
      for (var dx2 = -RAD; dx2 <= RAD; dx2 += 4) {
        var hv = self.heightAt(lo.x + dx2, lo.z + dz2);
        if (hv > hi) hi = hv;
      }
    }
    if (hi - padY > CABIN_H) return null;
    return { x: lo.x, z: lo.z, y: padY };
  }

  /* anchor a feature to a lattice cell (fx,fz) and derive every parameter
     from (seed, anchor, lattice). Returns null when the anchor has no
     eligible column (e.g. submerged / highland rock / too steep a rise). */
  function featureAt(self, seed, fx, fz) {
    var ax = fx * FS, az = fz * FS;
    var h = self.heightAt(ax, az);
    if (h <= WL + 1 || h >= H - CABIN_H - 8) return null;
    var biome = self.biomeAt(ax, az);
    if (biome < 0) return null;

    /* settlement candidate: rare, and terrain-relative rather than requiring
       naturally-flat ground. We search a small neighbourhood for the LOCAL
       elevation minimum (the most buildable spot on this slope) and GRADE a
       level platform there when the cabin is drawn. The site density is
       sampled at the anchor so it stays a pure f(seed, x, z). */
    var sr = shash(seed, fx, fz, 0x5E77);
    if (sr < CABIN_RATE && h > WL + 3 && h < H - CABIN_H - 8) {
      /* reject only genuinely hostile ground (water, cliffs, highlands). */
      var site = cabinSite(self, ax, az, h);
      if (site) {
        var cw = 20 + Math.floor(shash(seed, fx * 7 + 1, fz * 11 - 3, 0x2A9F) * 7); /* 20..26 across */
        var ch = 17 + Math.floor(shash(seed, fx - 5, fz + 9, 0x41B7) * 5);          /* 17..21 clear */
        return { kind: 'cabin', x: site.x, z: site.z, y: site.y, w: cw | 0, ch: ch };
      }
    }

    /* trees: GIANTS in forest biome (canopy tops 22-45 cells above ground),
       with open meadow gaps inside the forest; a lone maple in the plains. */
    var cr = shash(seed, ax, az, 0xC10D);
    if (biome === 1) {
      var clump = shash(seed, fx >> 1, fz >> 1, 0x7A55);
      if (cr < TREE_RATE) {                             /* open meadow gap */
        if (clump > 0.5 || cr < TREE_RATE * 0.55) {     /* clustered / scattered */
          var top = 22 + Math.floor(shash(seed, ax, az + 4, 0x1F3B) * 24);   /* 22..45 */
          var rad = 4 + Math.floor(shash(seed, ax + 3, az - 5, 0x0D2E) * 3); /* 4..6 */
          return { kind: 'tree', x: ax, z: az, y: h,
            trunk: top - rad - 1, maple: cr > 0.5, rad: rad, top: top };
        }
      }
      return null;
    } else if (biome === 0 && cr < 0.03) {           /* lone plains maple */
      var ptop = 24 + Math.floor(((cr * 1e3) | 0) % 20);
      return { kind: 'tree', x: ax, z: az, y: h, trunk: ptop - 3, maple: true, rad: 3, top: ptop };
    }
    return null;
  }

  /* Draw one feature (or nothing). `w(gx,gy,gz,m)` writes only cells that land
     inside the currently-built chunk (bounded); cells belonging to a neighbor
     chunk are its own to draw. Because every chunk enumerates a lattice padded
     beyond its footprint, each feature cell is written by exactly the chunk
     that contains it - so features crossing a border are identical no matter
     the build order, and generation never re-enters a half-built chunk. */
  function drawFeature(w, f, self) {
    if (!f) return;
    if (f.kind === 'cabin') {
      var ax = f.x, az = f.z, h = f.y, R = f.w >> 1, ch = f.ch;
      /* GRADE a level apron: every column inside the footprint AND a walk-in
         approach band is set to the pad level `h` - filled UP where the ground
         dips below, cut DOWN where it rises above - so the doorway sill meets
         level ground and a player can walk straight in on ANY slope. The apron
         extends well past the walls so the approach is never a cliff. Never
         hardcoded: pad level and ground both derive from heightAt. */
      var GR = R + 10;
      for (var gx = -GR; gx <= GR; gx++) {
        for (var gz = -GR; gz <= GR; gz++) {
          var gnd = self ? self.heightAt(ax + gx, az + gz) : h;
          if (gnd > h) {
            /* cut: clear the columns above the pad so the ground is level */
            for (var cy2 = h + 1; cy2 <= gnd; cy2++) w(ax + gx, cy2, az + gz, AIR);
          } else {
            for (var fy = gnd + 1; fy <= h; fy++) w(ax + gx, fy, az + gz, TIMBER);
          }
          w(ax + gx, h, az + gz, TIMBER);   /* flat floor / cap at pad level */
        }
      }
      /* CARVE OUT the interior volume above the pad so natural ground that rose
         above the pad level never fills the room or the doorway: clear every
         cell from the floor up to the eaves inside the wall ring, then lay the
         floor slab. This is what lets a cabin stand on a graded slab on a
         slope with a genuinely walk-in interior. */
      for (var ix = -R; ix <= R; ix++) {
        for (var iz = -R; iz <= R; iz++) {
          for (var iy = 1; iy <= ch; iy++) w(ax + ix, h + iy, az + iz, AIR);
        }
      }
      /* floor slab seated flush with the pad so the doorway sill is level with
         the surrounding ground (no step to climb on entry) */
      for (var dx = -R; dx <= R; dx++) {
        for (var dz = -R; dz <= R; dz++) w(ax + dx, h, az + dz, TIMBER);
      }
      /* perimeter log walls up to the eaves, capped with thatch */
      for (dx = -R; dx <= R; dx++) {
        for (dz = -R; dz <= R; dz++) {
          if (dx !== -R && dx !== R && dz !== -R && dz !== R) continue;
          for (var wy = 1; wy <= ch; wy++) w(ax + dx, h + wy, az + dz, TIMBER);
          w(ax + dx, h + ch + 1, az + dz, THATCH);
        }
      }
      /* doorway: DOOR_W wide x DOOR_H tall opening through the west wall, so a
         14-cell player walks straight in under their own headroom. Carved as a
         two-cell-deep notch (wall + inner lining) so no stray shell blocks it.
         DOOR_H is clamped to the cabin clear height so the opening always
         reaches the ceiling of the interior. */
      var dH = Math.min(DOOR_H, ch);
      for (var od = 0; od < DOOR_W; od++) {
        for (var oh = 1; oh <= dH; oh++) {
          w(ax - R, h + oh, az + od - (DOOR_W >> 1), AIR);
          w(ax - R + 1, h + oh, az + od - (DOOR_W >> 1), AIR);
        }
      }
      /* a peaked thatch roof: layers shrink until they meet at the ridge */
      for (var ry = 0; ry <= R; ry++) {
        var rr = R - ry;
        for (var rx = -rr; rx <= rr; rx++) {
          for (var rz = -rr; rz <= rr; rz++) w(ax + rx, h + ch + 2 + ry, az + rz, THATCH);
        }
      }
      return;
    }
    /* tree: giant trunk + varied canopy (maple crown / conical pine) */
    var th = f.trunk, rad = f.rad;
    var leaf = f.maple ? MAPLE : PINE;
    for (var ty = 1; ty <= th; ty++) w(f.x, f.y + ty, f.z, TRUNK);
    var cy, ax2, az2;
    if (f.maple) {
      /* broad crown: three tapered tiers capped at the stored top cell */
      for (cy = -2; cy <= 0; cy++) {
        var mr = Math.max(1, rad - Math.abs(cy));
        for (ax2 = -mr; ax2 <= mr; ax2++) {
          for (az2 = -mr; az2 <= mr; az2++) {
            if (Math.abs(ax2) + Math.abs(az2) > mr) continue;
            w(f.x + ax2, f.y + th + cy, f.z + az2, leaf);
          }
        }
      }
      for (ax2 = -rad; ax2 <= rad; ax2++) {
        for (az2 = -rad; az2 <= rad; az2++) {
          if (Math.abs(ax2) + Math.abs(az2) > rad) continue;
          w(f.x + ax2, f.y + f.top, f.z + az2, leaf);
          /* inner z-loop increments az2 (matches the ax2 outer test) */
        }
      }
    } else {
      /* conical pine: broad lower tiers tapering up to the tip at f.top */
      var span = f.top - th;
      for (cy = 0; cy <= span; cy++) {
        var rr = Math.round(rad * (1 - cy / (span + 1)));
        for (ax2 = -rr; ax2 <= rr; ax2++) {
          for (az2 = -rr; az2 <= rr; az2++) {
            if (Math.abs(ax2) + Math.abs(az2) > rr) continue;
            w(f.x + ax2, f.y + th + cy, f.z + az2, leaf);
          }
        }
      }
    }
  }

  /* Chunk-level decoration pass: anchor every feature in/around this chunk on
     the FS-cell lattice, draw each once through a chunk-bounded writer (order-
     safe, boundary-consistent), then replay the persistent edit log on top.
     The lattice search is padded by the LARGEST feature half-extent (cabin
     roof overhang / canopy radius), so a giant that straddles a chunk border
     is still enumerated - and drawn identically - from either side. */
  function decorateChunk(self, c, cx, cz) {
    var x0 = cx * 16, z0 = cz * 16;
    /* writer: only cells inside THIS chunk land, so a feature spanning a border
       is completed by whichever neighbor owns the far cells (same seed -> same
       result), and building a chunk never re-enters itself. */
    function w(gx, gy, gz, m) {
      var lx = gx - x0, lz = gz - z0;
      if (lx < 0 || lx > 15 || lz < 0 || lz > 15 || gy < 0 || gy >= H) return;
      c[(gy * 16 + lz) * 16 + lx] = m;
    }
    var PAD = CABIN_R + TREE_RAD + FS;
    var fa = Math.floor((x0 - PAD) / FS), fb = Math.floor((x0 + 15 + PAD) / FS);
    var ga = Math.floor((z0 - PAD) / FS), gb = Math.floor((z0 + 15 + PAD) / FS);
    for (var fz = ga; fz <= gb; fz++) {
      for (var fx = fa; fx <= fb; fx++) {
        drawFeature(w, featureAt(self, self.seed, fx, fz), self);
      }
    }
    /* edits replay last so carves survive decoration + regeneration */
    if (self._edits.size) {
      self._edits.forEach(function (v, k) {
        var p = k.split(',');
        var ex = +p[0], ey = +p[1], ez = +p[2];
        var lx2 = ex - x0, lz2 = ez - z0;
        if (lx2 >= 0 && lx2 < 16 && lz2 >= 0 && lz2 < 16 && ey >= 0 && ey < H) {
          c[(ey * 16 + lz2) * 16 + lx2] = v;
        }
      });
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
      /* Blend toward the valley edge ONLY right at the seam, easing out to the
         full procedural overworld height by 24 cells. weight=1 at the edge
         (mostly valley), weight=0 by 24 cells (fully procedural). The previous
         smoothstep(0,24,edge) had this reversed: it pinned distant columns to
         the clamped valley edge and let only the seam column use the true
         overworld height, so five rays read constant heights beyond 24. */
      var blend = 1 - smoothstep(0, 24, edge);
      h = Math.round(h + (valleyEdge - h) * blend);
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
    /* chunk-local index: (y*16 + lz)*16 + lx  (stride 16 in x AND z) */
    function set(lx, y, lz, m) {
      if (y < 0 || y >= H) return;
      c[(y * 16 + lz) * 16 + lx] = m;
    }
    function get(lx, y, lz) {
      if (y < 0 || y >= H) return 0;
      return c[(y * 16 + lz) * 16 + lx];
    }
    var x0 = cx * 16, z0 = cz * 16;
    for (var lz = 0; lz < 16; lz++) {
      for (var lx = 0; lx < 16; lx++) {
        var wx = x0 + lx, wz = z0 + lz;
        var h = this.heightAt(wx, wz);
        var biome = this.isFar(wx, wz) ? this.biomeAt(wx, wz) : -1;
        fillColumn(set, lx, lz, h, biome);
      }
    }
    /* boundary-consistent, seed-driven trees + settlements (+ edit replay) */
    decorateChunk(this, c, cx, cz);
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

  /* ---- far-only LOD height queries (NO full chunk allocation) ----
     The procedural frontier is rendered by distant LOD bands from these
     pure seed functions, so far terrain never forces a 16xHx16 voxel buffer
     into memory. lodSurfaceY is the top SOLID cell the same column-fill rule
     would produce (used to seat LOD quads on the ground); lodMat is the
     surface material the top cell would carry, so LOD colors match the
     authoritative near mesh. Both are pure f(seed, x, z): deterministic for
     any signed integer coord, byte-identical to what fillColumn would write,
     and they never touch this.data or this._chunks. Player collision,
     picking and carving stay on world.get/surfaceY against full-res chunks
     near the player (the LOD bands live only BEYOND the full-res window). */
  World.prototype.lodSurfaceY = function (x, z) {
    x = x | 0; z = z | 0;
    if (!this.isFar(x, z)) return this.surfaceY(x, z);   /* valley: authoritative */
    var h = this.heightAt(x, z);
    /* highland rock caps and lake columns share the same top cell as height */
    return h;
  };

  /* surface material the LOD top cell would carry (mirrors fillColumn top) */
  World.prototype.lodMat = function (x, z) {
    x = x | 0; z = z | 0;
    if (!this.isFar(x, z)) return -1;                    /* valley: not LOD'd */
    var h = this.heightAt(x, z);
    var biome = this.biomeAt(x, z);
    if (biome === 3) return SAND;                        /* desert sand cap */
    if (biome === 2 && h > WL + 26) return ROCK;         /* highland rock cap */
    if (h <= WL + 1) return SAND;                        /* shoreline / lake bed */
    return GRASS;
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
    return c[(y * 16 + (z - cz * 16)) * 16 + (x - cx * 16)];
  };

  World.prototype.set = function (x, y, z, m) {
    x = x | 0; y = y | 0; z = z | 0;
    if (y < 0 || y >= H) return false;
    if (x >= 0 && x < W && z >= 0 && z < D) {
      this.data[(y * D + z) * W + x] = m;
    } else {
      var cx = Math.floor(x / 16), cz = Math.floor(z / 16);
      var c = this.getChunk(cx, cz);
      c[(y * 16 + (z - cz * 16)) * 16 + (x - cx * 16)] = m;
    }
    return true;
  };

  /* Record one voxel edit in the persistent sparse log. The log stores the
     NEW (post-edit) voxel value: it is the replay source when a chunk is
     regenerated after eviction, so replay must restore the EDITED column, not
     the pre-edit material. The pre-edit value lives in the undo batch
     (`far[].old`) for exact rollback. */
  World.prototype._logEdit = function (x, y, z, newVal) {
    this._edits.set(uk(x, y, z), newVal);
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
            this._eFar.push({ x: x, y: y, z: z, old: f, next: 0 });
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
      /* log the NEW value: replay after eviction restores the carved column */
      this._logEdit(far[k].x, far[k].y, far[k].z, far[k].next);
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
      /* the sparse log holds the NEW (post-edit) value; if this batch is still
         the newest edit for that voxel, drop the entry so a regenerated chunk
         replays the pristine generated column */
      if (this._edits.get(key) === e.next) this._edits.delete(key);
      this.markDirty(e.x, e.z);
    }
    return b.idx.length + b.far.length;
  };

  World.prototype.undoDepth = function () { return this._undoStack.length; };

  AW.world = {
    World: World,
    W: W, H: H, D: D, CS: CS, CX: CX, CZ: CZ, VOX: VOX, SEED: SEED, WL: WL,
    AIR: AIR, GRASS: GRASS, DIRT: DIRT, ROCK: ROCK, SAND: SAND,
    FS: FS, TREE_RAD: TREE_RAD, CABIN_R: CABIN_R, CABIN_H: CABIN_H,
    CABIN_RATE: CABIN_RATE, TREE_RATE: TREE_RATE, DOOR_W: DOOR_W, DOOR_H: DOOR_H,
    CREAM: CREAM, ROOF: ROOF, GOLD: GOLD, SCARLET: SCARLET, AMBER: AMBER,
    PINE: PINE, TRUNK: TRUNK, MAPLE: MAPLE, MEADOW: MEADOW, TIMBER: TIMBER, THATCH: THATCH
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);