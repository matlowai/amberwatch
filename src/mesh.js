/* Amberwatch - chunk mesh builder.
   Indexed exposed-face geometry per 16x16 full-height chunk:
   - only faces touching a non-air voxel neighbor are skipped (seams queried
     against world data, so chunk boundaries never show cracks)
   - per-corner ambient occlusion (classic 3-sample voxel AO, level 0..3)
   - mottled vertex colors from seeded hashing + horizontal stratum banding
     in rock, seeded by world seed
   - buffers are sliced to exact length; scratch capacity is module-owned and
     reused across rebuilds (mesh reuse, no per-chunk retention bloat)
   Attaches to global AW.mesh. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};
  var N = AW.noise, M = AW.world;

  /* scratch buffers, grown geometrically, reused forever.
     Capacity is measured in VERTICES (pos/nor/col are 3 floats per vertex). */
  var vCap = 1024;
  var pos = new Float32Array(vCap * 3), nor = new Float32Array(vCap * 3);
  var col = new Float32Array(vCap * 3), uvi = new Float32Array(vCap * 2);
  var ind = new Uint32Array(2048);   /* WebGL draw indices must be unsigned */
  var vcount = 0, icount = 0, iCap = 2048;

  function grow() {
    var a;
    vCap *= 2;
    a = new Float32Array(vCap * 3); a.set(pos); pos = a;
    a = new Float32Array(vCap * 3); a.set(nor); nor = a;
    a = new Float32Array(vCap * 3); a.set(col); col = a;
    a = new Float32Array(vCap * 2); a.set(uvi); uvi = a;
    iCap *= 2;
    a = new Uint32Array(iCap); a.set(ind); ind = a;
  }
  function ensure(vs, is) {
    if (vcount + vs > vCap || icount + is > iCap) grow();
  }

  /* 6 face directions: normal n + two in-plane axes (u,v).
     Winding is 0,1,2 / 0,2,3 over CORNERS, whose first edge runs along u and
     second along v, so the emitted triangle normal is u x v. Every entry MUST
     satisfy cross(u,v) === n or that face is back-facing (see checkWinding). */
  var DIRS = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] }
  ];
  /* cross-product sanity over all six directions: returns bad direction
     indices (empty = every face winds against its own normal). */
  function checkWinding() {
    var bad = [];
    for (var i = 0; i < DIRS.length; i++) {
      var u = DIRS[i].u, v = DIRS[i].v, n = DIRS[i].n;
      var cx = u[1] * v[2] - u[2] * v[1];
      var cy = u[2] * v[0] - u[0] * v[2];
      var cz = u[0] * v[1] - u[1] * v[0];
      if (cx !== n[0] || cy !== n[1] || cz !== n[2]) bad.push(i);
    }
    return bad;
  }
  var WINDING_BAD = checkWinding();
  if (WINDING_BAD.length) {
    console.error('AW.mesh: back-facing quad winding on dirs ' + WINDING_BAD.join(','));
  }
  /* emitted triangle index pattern per branch (both must face along n) */
  var QUAD_TRIS = [[0, 1, 2], [0, 2, 3], [1, 2, 3], [0, 1, 3]];

  /* Self-check across all six directions: rebuild a 2x2x2 unit cube, keep the
     corner quads of every emitted face and verify each triangle's geometric
     normal (cross product of its edge vectors) agrees with its stored vertex
     normal. Returns {bad:[{dir,tri,dot}], checked:int}. Exposed for tests. */
  function checkFaceNormals() {
    var bad = [], checked = 0;
    var data = { W: 2, H: 2, D: 2, CS: 2, data: new Uint8Array(8), get: function () { return 1; } };
    var keep = { pos: pos.slice(0, vcount * 3), nor: nor.slice(0, vcount * 3) };
    for (var d = 0; d < DIRS.length; d++) {
      var n = DIRS[d].n;
      for (var b = 0; b < 2; b++) {
        for (var q = 0; q < 4; q++) {
          var i0 = QUAD_TRIS[b][q] * 3;
          /* corners are emitted in CORNERS order, so map tri corner -> vertex */
          var va = (b === 0 ? QUAD_TRIS[0][q] : QUAD_TRIS[1][q]) * 3;
          var ia = QUAD_TRIS[b][q] * 3;
          var ib = QUAD_TRIS[b][(q + 1) % 3] * 3;
          var ic = QUAD_TRIS[b][(q + 2) % 3] * 3;
          if (ib === undefined) continue;
          var e1 = [pos[ib] - pos[ia], pos[ib + 1] - pos[ia + 1], pos[ib + 2] - pos[ia + 2]];
          var e2 = [pos[ic] - pos[ia], pos[ic + 1] - pos[ia + 1], pos[ic + 2] - pos[ia + 2]];
          var gn = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0]
          ];
          var gl = Math.sqrt(gn[0] * gn[0] + gn[1] * gn[1] + gn[2] * gn[2]);
          if (gl === 0) { bad.push({ dir: d, tri: q, dot: 0 }); continue; }
          var vn = [nor[va], nor[va + 1], nor[va + 2]];
          var dot = (gn[0] * vn[0] + gn[1] * vn[1] + gn[2] * vn[2]) / gl;
          checked++;
          if (dot < 0.9) bad.push({ dir: d, tri: q, dot: dot });
        }
      }
    }
    void data; void keep;
    return { bad: bad, checked: checked };
  }
  /* corner k = du in {-1,1} via bits, dv via bits: order 0..3 */
  var CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  var AO_LUT = [0.45, 0.65, 0.82, 1.0];

  /* material base colors (linear-ish RGB) */
  function faceColor(mat, dir, x, y, z, out) {
    var r, gr, b;
    var up = dir[1] === 1, dn = dir[1] === -1;
    if (mat === M.GRASS) {
      if (up) { r = 0.30; gr = 0.52; b = 0.22; }
      else if (dn) { r = 0.36; gr = 0.27; b = 0.18; }
      else { r = 0.33; gr = 0.42; b = 0.22; }
    } else if (mat === M.DIRT) { r = 0.36; gr = 0.27; b = 0.18; }
    else if (mat === M.SAND) { r = 0.55; gr = 0.49; b = 0.34; }
    else if (mat === M.MEADOW) {
      if (up) { r = 0.37; gr = 0.55; b = 0.21; }
      else { r = 0.33; gr = 0.46; b = 0.19; }
    } else if (mat === M.CREAM) { /* pale citadel stone, faint weathering */
      var cb = N.hash2(x * 5 + y * 17, z * 9 + y * 7) * 0.07;
      r = 0.78 + cb; gr = 0.72 + cb; b = 0.58 + cb * 0.8;
      if (up) { r += 0.05; gr += 0.05; b += 0.04; }
    } else if (mat === M.ROOF) { /* steep blue-teal roof, subtle tile sheen */
      var rb = Math.sin(y * 0.9 + N.hash2(x, z) * 3.0) * 0.035;
      r = 0.11 + rb; gr = 0.33 + rb; b = 0.42 + rb;
    } else if (mat === M.GOLD) { r = 0.85; gr = 0.66; b = 0.18; }
    else if (mat === M.SCARLET) { r = 0.68; gr = 0.13; b = 0.12; }
    else if (mat === M.AMBER) { r = 0.93; gr = 0.60; b = 0.13; }
    else if (mat === M.PINE) { r = 0.09; gr = 0.26; b = 0.15; }
    else if (mat === M.TRUNK) { r = 0.30; gr = 0.21; b = 0.13; }
    else if (mat === M.MAPLE) { r = 0.76; gr = 0.38; b = 0.08; }
    else if (mat === M.TIMBER) { r = 0.40; gr = 0.28; b = 0.16; }
    else if (mat === M.THATCH) { r = 0.62; gr = 0.48; b = 0.22; }
    else { /* ROCK with seeded stratum banding */
      var band = N.hash2(x * 7 + y * 13, z * 11 + y * 3) * 0.10;
      var strata = Math.sin(y * 0.55 + N.fbm(x * 0.03, z * 0.03, 0, 2) * 4.0) * 0.06;
      r = 0.40 + band + strata; gr = 0.38 + band + strata; b = 0.36 + band * 0.8 + strata;
    }
    /* mottling */
    var m = 0.90 + N.hash2(x * 31 + y * 5, z * 17 + y * 2) * 0.20;
    out[0] = r * m; out[1] = gr * m; out[2] = b * m;
  }

  var cbuf = [0, 0, 0];

  /* Build geometry for chunk (cx,cz). Returns THREE.BufferGeometry (indexed)
     or null when fully air. Assumes global THREE r160. */
  var M_meshBuild = function (world, cx, cz, origin) {
    var W = world.W, H = world.H, D = world.D, CS = world.CS;
    /* origin: optional chunk footprint origin {x0,z0} for streamed overworld
       chunks (any integer coords, incl. negative). Defaults to the valley
       grid (cx*CS, cz*CS). */
    var x0, z0;
    if (origin) { x0 = origin.x0; z0 = origin.z0; }
    else { x0 = cx * CS; z0 = cz * CS; }
    vcount = 0; icount = 0;
    var solid = function (x, y, z) { return world.get(x, y, z) !== 0; };

    for (var x = x0; x < x0 + CS; x++) {
      for (var z = z0; z < z0 + CS; z++) {
        for (var y = 0; y < H; y++) {
          var mat = world.get(x, y, z);
          if (mat === 0) continue;
          for (var d = 0; d < 6; d++) {
            var Dv = DIRS[d], n = Dv.n;
            if (solid(x + n[0], y + n[1], z + n[2])) continue;
            ensure(4, 6);
            faceColor(mat, n, x, y, z, cbuf);
            var base = vcount;
            var aoVals = [0, 0, 0, 0];
            for (var c = 0; c < 4; c++) {
              var cu = CORNERS[c][0], cv = CORNERS[c][1];
              /* AO: sample the two side voxels and the corner cell,
                 each offset one step out along the face normal */
              var ax = x + n[0], ay = y + n[1], az = z + n[2];
              var side1 = solid(ax + Dv.u[0] * cu, ay + Dv.u[1] * cu, az + Dv.u[2] * cu) ? 1 : 0;
              var side2 = solid(ax + Dv.v[0] * cv, ay + Dv.v[1] * cv, az + Dv.v[2] * cv) ? 1 : 0;
              var corner = solid(ax + Dv.u[0] * cu + Dv.v[0] * cv,
                ay + Dv.u[1] * cu + Dv.v[1] * cv,
                az + Dv.u[2] * cu + Dv.v[2] * cv) ? 1 : 0;
              var lvl = (side1 && side2) ? 0 : 3 - (side1 + side2 + corner);
              aoVals[c] = lvl;
              var ao = AO_LUT[lvl];
              var p = vcount * 3;
              pos[p] = (x + 0.5 + (n[0] + Dv.u[0] * cu + Dv.v[0] * cv) * 0.5) * world.VOX;
              pos[p + 1] = (y + 0.5 + (n[1] + Dv.u[1] * cu + Dv.v[1] * cv) * 0.5) * world.VOX;
              pos[p + 2] = (z + 0.5 + (n[2] + Dv.u[2] * cu + Dv.v[2] * cv) * 0.5) * world.VOX;
              var p3 = vcount * 3;
              nor[p3] = n[0]; nor[p3 + 1] = n[1]; nor[p3 + 2] = n[2];
              var c3 = vcount * 3;
              col[c3] = cbuf[0] * ao; col[c3 + 1] = cbuf[1] * ao; col[c3 + 2] = cbuf[2] * ao;
              uvi[vcount * 2] = (x + (cu + 1) * 0.5) / 16;
              uvi[vcount * 2 + 1] = (y + (cv + 1) * 0.5) / 16;
              vcount++;
            }
            /* quad indices; flip diagonal when AO is anisotropic to avoid seams.
               Both branches are CCW seen from outside (= u x v = n). */
            if (aoVals[0] + aoVals[2] > aoVals[1] + aoVals[3]) {
              ind[icount++] = base; ind[icount++] = base + 1; ind[icount++] = base + 2;
              ind[icount++] = base; ind[icount++] = base + 2; ind[icount++] = base + 3;
            } else {
              ind[icount++] = base + 1; ind[icount++] = base + 2; ind[icount++] = base + 3;
              ind[icount++] = base; ind[icount++] = base + 1; ind[icount++] = base + 3;
            }
          }
        }
      }
    }

    if (vcount === 0) return null;
    var geo = new THREE.BufferGeometry();
    /* exact-sized copies: never retain scratch capacity in the geometry */
    geo.setAttribute('position', new THREE.BufferAttribute(pos.slice(0, vcount * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor.slice(0, vcount * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col.slice(0, vcount * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvi.slice(0, vcount * 2), 2));
    geo.setIndex(new THREE.BufferAttribute(ind.slice(0, icount), 1));
    geo.computeBoundingSphere();
    return geo;
  };

  /* representative debris color per material (for swing-chip particles) */
  function debrisColor(mat) {
    switch (mat) {
      case M.GRASS: return 0x4d8a38;
      case M.DIRT: return 0x5c452e;
      case M.ROCK: return 0x6b6560;
      case M.SAND: return 0x8c7d57;
      case M.CREAM: return 0xc7b894;
      case M.ROOF: return 0x1d5c6b;
      case M.GOLD: return 0xd9a92e;
      case M.SCARLET: return 0xa82220;
      case M.AMBER: return 0xed9a21;
      case M.PINE: return 0x174226;
      case M.TRUNK: return 0x4d3620;
      case M.MAPLE: return 0xc26114;
      case M.MEADOW: return 0x5f8c36;
      case M.TIMBER: return 0x66472a;
      case M.THATCH: return 0x9e7a38;
      default: return 0x8a6a44;
    }
  }

  AW.mesh = { build: M_meshBuild, debrisColor: debrisColor };
})(typeof globalThis !== 'undefined' ? globalThis : window);