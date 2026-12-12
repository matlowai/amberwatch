/* Amberwatch - distant Level-Of-Detail terrain for the procedural frontier.
   The full-res voxel window around the player stays authoritative: collision,
   picking, carving and the streamed/meshed chunks near the eye are untouched.
   Beyond that window this module renders SIMPLIFIED, SEED-MATCHED terrain in
   two cheaper distance bands so the frontier reads as continuous country
   instead of a hard voxel cliff, without ever allocating a full chunk buffer
   for far columns.

   How it works:
     - Far heights come from world.lodSurfaceY / world.lodMat, which are pure
       f(seed, x, z) and never touch world.data or world._chunks. So querying
       distant terrain forces NO 16xHx16 voxel allocation (verified in tests).
     - Each band samples the seed heightfield on a coarser grid (voxel step)
       and emits a shared-edge heightfield mesh per tile. Tiles within a band
       share their global edge columns, so heights match exactly across a tile
       seam -> no cracks between same-band tiles.
     - Every tile carries a downward SKIRT on all four borders. Interior skirts
       are hidden by neighbor tops; the skirt that faces a DIFFERENT band (or
       the fog) is what hides the resolution mismatch at a band boundary, so
       transitions never open a hole and never pop as the eye moves.
     - The valley footprint is authoritative and meshed by the host at full
       res, so any tile that would overlap the valley is skipped: the valley
       and the far layers can never obscure one another.
     - Tiles are keyed by absolute coords and reused; per frame we build a
       bounded number of missing tiles nearest-first and dispose tiles that
       fall outside their band (or inside the full-res window), so mesh count
       stays bounded and geometry is recycled as the player travels.

   Attaches to global AW.lod; load AFTER world, BEFORE main. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  /* +Y-facing top quad winding (verified: normal = +Y, front-facing from the
     eye above). Indices reference the four grid corners a,b,c,d below. */

  function install(world, opts) {
    opts = opts || {};
    var THREE = g.THREE;
    var scene = opts.scene || null;
    var VOX = world.VOX, H = world.H;
    var keepR = opts.keepRadius === undefined ? 5 : opts.keepRadius;

    /* Two cheaper distance bands. Membership is decided by a tile's CENTER
       chunk Chebyshev distance from the player's chunk:
         d <= keepR + nearMargin  -> full-res / streamed window: skip (LOD must
                                      not overlap or obscure the authoritative
                                      full-res terrain near the eye)
         d <= band1.outer         -> band 1 (step 8 = ~1m grid)
         d <= band2.outer         -> band 2 (step 20 = ~2.4m grid)
         beyond                   -> not rendered (mountain silhouettes + fog)
       steps and tile sizes differ per band; the skirt hides the boundary.
       Tile footprints are kept comparable to the band width so each band is
       well-populated (a band whose tile is wider than the band gap would be
       empty, since adjacent tiles jump a whole tile per index step). */
    var BANDS = [
      { name: 'band1', step: 8,  samples: 12, outer: 40,  color: 'near' },
      { name: 'band2', step: 20, samples: 12, outer: 110, color: 'far' }
    ];
    var nearMargin = 3;                 /* chunk guard band around full-res */
    var SKIRT = 48;                     /* downward skirt depth in voxels */

    /* dedicated material: vertexColors + DoubleSide so the (mostly hidden)
       skirt and any boundary quad always renders regardless of facing. */
    var material = opts.material
      || new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });

    /* per-band tile cache: key "tx,tz" -> THREE.Mesh (or headless stand-in) */
    var tiles = [new Map(), new Map()];

    /* valley footprint (voxel rect) that LOD must never cover */
    var VMINX = 0, VMAXX = world.W, VMINZ = 0, VMAXZ = world.D;
    function tileHitsValley(tx, tz, tileVox) {
      var x0 = tx * tileVox, x1 = x0 + tileVox;
      var z0 = tz * tileVox, z1 = z0 + tileVox;
      return !(x1 <= VMINX || x0 >= VMAXX || z1 <= VMINZ || z0 >= VMAXZ);
    }

    /* coarse surface color for a LOD top vertex, matched to the near palette
       so the two resolutions read as the same country. */
    var CB = {
      grass: [0.31, 0.50, 0.22],
      sand: [0.55, 0.49, 0.34],
      rock: [0.42, 0.40, 0.37]
    };
    function lodColor(matId, wx, wz, out) {
      var c;
      if (matId === world.SAND) c = CB.sand;
      else if (matId === world.ROCK) c = CB.rock;
      else c = CB.grass;
      /* gentle seeded mottle so flat LOD isn't a dead solid color */
      var m = 0.9 + AW.noise.hash2(wx * 7 + 11, wz * 5 - 3) * 0.18;
      out[0] = c[0] * m; out[1] = c[1] * m; out[2] = c[2] * m;
    }

    /* Build one tile's geometry from the seed heightfield. Returns a
       THREE.BufferGeometry or null (fully skipped). */
    function buildTile(band, tx, tz) {
      var step = band.step, N = band.samples;
      var tileVox = step * N;
      if (tileHitsValley(tx, tz, tileVox)) return null;

      var baseX = tx * tileVox, baseZ = tz * tileVox;
      var nV = (N + 1) * (N + 1);
      /* heights + colors sampled once per grid node (shared with neighbors) */
      var hM = new Float32Array(nV);          /* meters */
      var colv = new Float32Array(nV * 3);
      var col3 = [0, 0, 0];
      var gi = 0;
      for (var j = 0; j <= N; j++) {
        for (var i = 0; i <= N; i++) {
          var wx = baseX + i * step, wz = baseZ + j * step;
          var yv = world.lodSurfaceY(wx, wz);      /* pure seed, NO alloc */
          if (yv > H - 1) yv = H - 1;
          hM[gi] = yv * VOX;
          lodColor(world.lodMat(wx, wz), wx, wz, col3);
          colv[gi * 3] = col3[0]; colv[gi * 3 + 1] = col3[1]; colv[gi * 3 + 2] = col3[2];
          gi++;
        }
      }

      var pos = [], nor = [], col = [], ind = [];
      function node(i, j) { return j * (N + 1) + i; }
      function pushVert(i, j, yMeter) {
        pos.push((baseX + i * step) * VOX, yMeter, (baseZ + j * step) * VOX);
        nor.push(0, 1, 0);
        var g2 = node(i, j);
        col.push(colv[g2 * 3], colv[g2 * 3 + 1], colv[g2 * 3 + 2]);
        return pos.length / 3 - 1;
      }

      /* --- top surface: shared grid, +Y winding --- */
      for (j = 0; j < N; j++) {
        for (i = 0; i < N; i++) {
          var va = pushVert(i, j, hM[node(i, j)]);
          var vb = pushVert(i + 1, j, hM[node(i + 1, j)]);
          var vc = pushVert(i + 1, j + 1, hM[node(i + 1, j + 1)]);
          var vd = pushVert(i, j + 1, hM[node(i, j + 1)]);
          /* two CCW-from-above triangles (normal +Y) */
          ind.push(va, vc, vb);
          ind.push(va, vd, vc);
        }
      }

      /* --- downward skirt on all four borders (hides band seams) ---
         For each border edge, emit a quad from the top edge down by SKIRT. */
      var skirtVox = SKIRT;
      function skirtEdge(ia, ja, ib, jb) {
        var yA = hM[node(ia, ja)], yB = hM[node(ib, jb)];
        var tA = pushVert(ia, ja, yA);
        var tB = pushVert(ib, jb, yB);
        /* skirt verts: same xz, lowered */
        pos.push((baseX + ia * step) * VOX, yA - skirtVox * VOX, (baseZ + ja * step) * VOX);
        nor.push(0, 1, 0); col.push(colv[node(ia, ja) * 3], colv[node(ia, ja) * 3 + 1], colv[node(ia, ja) * 3 + 2]);
        var sA = pos.length / 3 - 1;
        pos.push((baseX + ib * step) * VOX, yB - skirtVox * VOX, (baseZ + jb * step) * VOX);
        nor.push(0, 1, 0); col.push(colv[node(ib, jb) * 3], colv[node(ib, jb) * 3 + 1], colv[node(ib, jb) * 3 + 2]);
        var sB = pos.length / 3 - 1;
        ind.push(tA, sA, sB);
        ind.push(tA, sB, tB);
      }
      for (i = 0; i < N; i++) {
        skirtEdge(i, 0, i + 1, 0);              /* north edge (j=0) */
        skirtEdge(i, N, i + 1, N);              /* south edge (j=N) */
        skirtEdge(0, i, 0, i + 1);              /* west edge (i=0) */
        skirtEdge(N, i, N, i + 1);              /* east edge (i=N) */
      }

      if (ind.length === 0) return null;
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(ind), 1));
      geo.computeBoundingSphere();
      return geo;
    }

    /* band membership from a tile's center chunk distance (Chebyshev) */
    function bandForTile(bandIdx, tx, tz, ccx, ccz, keepR_) {
      var band = BANDS[bandIdx];
      var tileVox = band.step * band.samples;
      var cx = Math.floor((tx * tileVox + tileVox * 0.5) / 16);
      var cz = Math.floor((tz * tileVox + tileVox * 0.5) / 16);
      var dx = Math.abs(cx - ccx), dz = Math.abs(cz - ccz);
      var d = dx > dz ? dx : dz;
      if (d <= keepR_ + nearMargin) return false;         /* full-res window */
      var lower = bandIdx === 0 ? (keepR_ + nearMargin) : BANDS[0].outer;
      return d > lower && d <= band.outer;
    }

    function key(tx, tz) { return tx + ',' + tz; }

    function buildOrRefresh(bandIdx, tx, tz) {
      var geo = buildTile(BANDS[bandIdx], tx, tz);
      var k = key(tx, tz);
      var mesh = tiles[bandIdx].get(k);
      if (!geo) {
        if (mesh) {
          if (scene && mesh.geometry) scene.remove(mesh);
          if (mesh.geometry && mesh.geometry.dispose) mesh.geometry.dispose();
          tiles[bandIdx].delete(k);
        }
        return false;
      }
      if (mesh && mesh.geometry) { mesh.geometry.dispose(); mesh.geometry = geo; return true; }
      if (scene && THREE) {
        mesh = new THREE.Mesh(geo, material);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = true;
        scene.add(mesh);
        tiles[bandIdx].set(k, mesh);
      } else {
        tiles[bandIdx].set(k, { geometry: geo });
      }
      return true;
    }

    function disposeTile(bandIdx, tx, tz) {
      var k = key(tx, tz);
      var mesh = tiles[bandIdx].get(k);
      if (!mesh) return;
      if (scene && mesh.geometry) scene.remove(mesh);
      if (mesh.geometry && mesh.geometry.dispose) mesh.geometry.dispose();
      tiles[bandIdx].delete(k);
    }

    var stats = { band1: 0, band2: 0, built: 0, pending: 0 };

    /* one LOD tick: for each band, plan the tile window, build missing tiles
       nearest-first within budget, and dispose out-of-band tiles. */
    function update(focus, budgetOpt) {
      var budget = budgetOpt === undefined ? 4 : budgetOpt;
      var ccx = Math.floor(focus.x / 16), ccz = Math.floor(focus.z / 16);
      var builtTotal = 0, pendingTotal = 0;

      for (var b = 0; b < BANDS.length; b++) {
        var band = BANDS[b];
        var tileVox = band.step * band.samples;
        /* tile footprint in CHUNK units */
        var tileChunks = tileVox / 16;
        /* the player's chunk maps to this tile index; scan a window of TILE
           indices around it (NOT chunk indices) so tiles tile the plane the
           way bandForTile expects. */
        var ptx = Math.floor(ccx / tileChunks), ptz = Math.floor(ccz / tileChunks);
        var span = Math.ceil(band.outer / tileChunks) + 1;
        var want = [];
        for (var dz = -span; dz <= span; dz++) {
          for (var dx = -span; dx <= span; dx++) {
            var tx = ptx + dx, tz = ptz + dz;
            if (!bandForTile(b, tx, tz, ccx, ccz, keepR)) continue;
            want.push({ tx: tx, tz: tz, d: dx * dx + dz * dz });
          }
        }
        want.sort(function (a, c) { return a.d - c.d; });

        /* dispose tiles now out of this band's window */
        var toRemove = [];
        tiles[b].forEach(function (mesh, k) {
          var p = k.split(',');
          var mtx = +p[0], mtz = +p[1];
          if (!bandForTile(b, mtx, mtz, ccx, ccz, keepR)) toRemove.push({ tx: mtx, tz: mtz });
        });
        for (var r = 0; r < toRemove.length; r++) disposeTile(b, toRemove[r].tx, toRemove[r].tz);

        /* build missing nearest-first. Each band gets its OWN share of the
           per-frame budget so a busy inner band can never starve the outer
           one (which would leave the far layer empty). */
        var bandBuilt = 0;
        for (var wi = 0; wi < want.length; wi++) {
          var w = want[wi];
          if (tiles[b].has(key(w.tx, w.tz))) continue;
          pendingTotal++;
          if (bandBuilt < budget) { buildOrRefresh(b, w.tx, w.tz); bandBuilt++; builtTotal++; }
        }
      }

      stats.band1 = tiles[0].size;
      stats.band2 = tiles[1].size;
      stats.built = builtTotal;
      stats.pending = pendingTotal;
      return { built: builtTotal, pending: pendingTotal, center: { cx: ccx, cz: ccz } };
    }

    return {
      update: update,
      bands: BANDS,
      stats: stats,
      tileCount: function () { return tiles[0].size + tiles[1].size; },
      bandCount: function (i) { return tiles[i].size; },
      /* warm the LOD around a focus (used by tests / initial frame) */
      warm: function (focus, maxIters) {
        var it = 0, res;
        do { res = update(focus, 8); it++; } while (res.pending > 0 && it < (maxIters || 200));
        return res;
      },
      disposeAll: function () {
        for (var b = 0; b < BANDS.length; b++) {
          var ks = [];
          tiles[b].forEach(function (m, k) { ks.push(k); });
          for (var i = 0; i < ks.length; i++) {
            var p = ks[i].split(','); disposeTile(b, +p[0], +p[1]);
          }
        }
      }
    };
  }

  AW.lod = { install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);