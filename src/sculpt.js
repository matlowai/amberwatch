/* Amberwatch - stage 2 sculptors (classic script, no deps).
   Attaches AW.citadel / AW.bridgeWorks / AW.paths / AW.flora.
   All three run inside World.prototype._gen (after terrain), so they are
   pure voxel writes: every stone, roof, trunk and wall is destructible by
   the same carveSphere/undo pipeline as terrain. Deterministic per seed.
   Load BEFORE src/main.js (needs AW.noise + AW.world at build time). */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  /* ---------- low level voxel helpers ---------- */
  function W_() { return AW.world; }

  function inB(w, x, y, z) { return x >= 0 && x < w.W && y >= 0 && y < w.H && z >= 0 && z < w.D; }

  function put(w, x, y, z, m) {
    x = x | 0; y = y | 0; z = z | 0;
    if (!inB(w, x, y, z)) return;
    w.data[(y * w.D + z) * w.W + x] = m;
  }

  function solidAt(w, x, y, z) { return w.get(x, y, z) !== 0; }

  function discFill(w, cx, cz, r, y, m) {
    var x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
    var z0 = Math.floor(cz - r), z1 = Math.ceil(cz + r);
    var r2 = r * r;
    for (var z = z0; z <= z1; z++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx, dz = z - cz;
        if (dx * dx + dz * dz <= r2) put(w, x, y, z, m);
      }
    }
  }

  /* grade a column to height y with a `mat` cap over rock fill (cut or fill) */
  function gradeCol(w, x, z, y, mat) {
    var M = W_(), t = w.surfaceY(x, z), yy;
    if (t > y) { for (yy = t; yy > y; yy--) put(w, x, yy, z, 0); }
    else {
      for (yy = t + 1; yy < y - 2; yy++) put(w, x, yy, z, M.ROCK);
      for (yy = Math.max(t + 1, y - 2); yy <= y; yy++) put(w, x, yy, z, mat);
    }
    if (t < y) put(w, x, y, z, mat);
  }

  function platform(w, cx, cz, r, y, mat) {
    var x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
    var z0 = Math.floor(cz - r), z1 = Math.ceil(cz + r);
    var r2 = r * r;
    for (var z = z0; z <= z1; z++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx, dz = z - cz;
        if (dx * dx + dz * dz <= r2) gradeCol(w, x, z, y, mat);
      }
    }
  }

  /* Walkable graded route: overlapping discs, integer heights => 1-voxel
     steps a player can actually climb. Any waypoint that would sit in the
     lake is auto-lifted to a stone causeway just above the waterline, so a
     route never terminates in water. */
  /* Nearest dry land column to (x,z), spiralling out; used to keep path
     endpoints out of the lake instead of stranding them on a causeway. */
  function nearestLand(w, x, z, maxR) {
    var M = W_();
    if (w.surfaceY(Math.round(x), Math.round(z)) > M.WL + 1) return { x: x, z: z };
    for (var r = 2; r <= (maxR || 40); r += 2) {
      for (var a = 0; a < 24; a++) {
        var ang = a / 24 * Math.PI * 2;
        var nx = Math.round(x + Math.cos(ang) * r), nz = Math.round(z + Math.sin(ang) * r);
        if (nx < 2 || nz < 2 || nx >= w.W - 2 || nz >= w.D - 2) continue;
        if (w.surfaceY(nx, nz) > M.WL + 1) return { x: nx, z: nz };
      }
    }
    return { x: x, z: z };
  }

  function route(w, pts, width, mat) {
    var M = W_(), hw = width * 0.5, minY = M.WL + 2;
    /* Resolve endpoint heights first: waypoints may carry only x/z, and an
       undefined height read as NaN would silently drop the whole grading. */
    var ys = new Array(pts.length);
    for (var q = 0; q < pts.length; q++) {
      var land = nearestLand(w, pts[q].x, pts[q].z, 34);
      pts[q].x = land.x; pts[q].z = land.z;
      var sx = Math.round(land.x), sz = Math.round(land.z);
      var ground = w.surfaceY(sx, sz);
      var y = (pts[q].y === undefined || pts[q].y === null || !isFinite(pts[q].y))
        ? ground : Math.round(pts[q].y);
      ys[q] = Math.max(y, ground > M.WL + 1 ? y : minY);
      pts[q].y = ys[q];
    }
    for (var s = 0; s < pts.length - 1; s++) {
      var a = pts[s], b = pts[s + 1];
      var dx = b.x - a.x, dz = b.z - a.z;
      var len = Math.sqrt(dx * dx + dz * dz);
      /* step at most ~1 voxel so overlapping discs form a continuous ribbon
         with no raw-terrain gaps between waypoints */
      var steps = Math.max(1, Math.ceil(len / Math.max(1, hw * 0.6)));
      for (var i = 0; i <= steps; i++) {
        var t = i / steps;
        var px = a.x + dx * t, pz = a.z + dz * t;
        var py = ys[s] + (ys[s + 1] - ys[s]) * t;
        /* shallow crossing: a low stone causeway keeps the walk dry */
        if (w.surfaceY(Math.round(px), Math.round(pz)) <= M.WL + 1) py = Math.max(py, minY);
        platform(w, px, pz, hw + 0.4, py, mat);
      }
    }
  }

  /* ---------- shared construction kit ---------- */

  /* hollow shell tower: `shape` 'round' | 'square'; crenellated crown;
     returns the top solid y so the caller can roof it. */
  function tower(w, cx, cz, r, y0, y1, M, opt) {
    opt = opt || {};
    var shell = opt.shell === undefined ? 1.7 : opt.shell;
    var hollow = opt.hollow !== false;
    var x0 = Math.floor(cx - r - 1), x1 = Math.ceil(cx + r + 1);
    var z0 = Math.floor(cz - r - 1), z1 = Math.ceil(cz + r + 1);
    function inside(x, z, rr) {
      var dx = x - cx, dz = z - cz;
      if (opt.shape === 'square') return Math.abs(dx) <= rr && Math.abs(dz) <= rr;
      return Math.sqrt(dx * dx + dz * dz) <= rr;
    }
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          if (!inside(x, z, r)) continue;
          var edge = !inside(x + 1, z, r - shell) || !inside(x - 1, z, r - shell) ||
            !inside(x, z + 1, r - shell) || !inside(x, z - 1, r - shell);
          if (hollow && !edge) { put(w, x, y, z, 0); continue; }
          put(w, x, y, z, M.CREAM);
        }
      }
    }
    /* crenellations: alternating merlons on the outer ring */
    if (opt.crown !== false) {
      var k = 0;
      for (var z2 = z0; z2 <= z1; z2++) {
        for (var x2 = x0; x2 <= x1; x2++) {
          if (!inside(x2, z2, r)) continue;
          var outer = !inside(x2 + 1, z2, r - shell) || !inside(x2 - 1, z2, r - shell) ||
            !inside(x2, z2 + 1, r - shell) || !inside(x2, z2 - 1, r - shell);
          if (!outer) continue;
          if (((x2 + z2 + k) & 1) === 0) { put(w, x2, y1 + 1, z2, M.CREAM); put(w, x2, y1 + 2, z2, M.CREAM); }
          k++;
        }
      }
    }
    /* amber window slits up the shaft */
    var N = AW.noise;
    var floors = opt.windows === undefined ? Math.max(2, Math.floor((y1 - y0) / 9)) : opt.windows;
    for (var f = 0; f < floors; f++) {
      var wy = y0 + 4 + Math.round(f * (y1 - y0 - 6) / Math.max(1, floors));
      var ang = N.hash2(cx * 3 + f, cz * 5 - f) * Math.PI * 2;
      var sx = Math.round(cx + Math.cos(ang) * r), sz = Math.round(cz + Math.sin(ang) * r);
      for (var dy = 0; dy < 2; dy++) put(w, sx, wy + dy, sz, M.AMBER);
      /* second slit opposite side on taller shafts */
      if ((y1 - y0) > 26) put(w, Math.round(cx - Math.cos(ang) * r), wy, Math.round(cz - Math.sin(ang) * r), M.AMBER);
    }
    return y1;
  }

  /* steep conical/pyramidal roof + gold spire + scarlet pennant */
  function roof(w, cx, cz, r, y0, M, spireH, pennant) {
    for (var rr = r + 1; rr >= 0; rr--) discFill(w, cx, cz, rr, y0 + (r + 1 - rr), M.ROOF);
    var topY = y0 + r + 1;
    for (var s = 1; s <= (spireH || 4); s++) put(w, cx, topY + s, cz, M.GOLD);
    if (pennant) {
      var py = topY + (spireH || 4);
      for (var i = 1; i <= 4; i++) put(w, cx + i, py, cz, M.SCARLET);
      put(w, cx + 1, py - 1, cz, M.SCARLET);
      put(w, cx + 2, py - 1, cz, M.SCARLET);
    }
    return topY;
  }

  /* sloped stone buttress hugging a wall face */
  function buttress(w, x, z, ox, oz, y0, h, M) {
    for (var i = 0; i < h; i++) {
      var bx = x + ox * i, bz = z + oz * i;
      var hh = h - Math.round(i * 1.1);
      for (var y = y0; y <= y0 + hh; y++) {
        put(w, bx, y, bz, M.CREAM);
        put(w, bx + oz, y, bz - ox, M.CREAM);
      }
    }
  }

  /* ============================ CITADEL ============================ */
  var citadel = {
    build: function (w) {
      var M = W_(), N = AW.noise;
      var hl = w.headland;
      var cx = hl.x, cz = hl.z;
      var base = Math.max(w.surfaceY(cx, cz), M.WL + 20);
      var top = base;

      /* --- coursed plateau: flatten the terraced crown into a keep yard --- */
      platform(w, cx, cz, 27, base, M.CREAM);
      platform(w, cx, cz, 20, base, M.CREAM);

      /* --- curtain wall on an ellipse, stepped to follow the terraces --- */
      var wrx = 30, wrz = 40;
      var SEG = 150;
      for (var s = 0; s < SEG; s++) {
        var a = s / SEG * Math.PI * 2;
        var px = cx + Math.cos(a) * wrx, pz = cz + Math.sin(a) * wrz;
        var step = Math.round(Math.sin(a * 3) * 1.5);          // gentle stepping
        var wy = base + 11 + step;
        /* gate gap on the west-north-west arc (bridge approach) */
        var ga = Math.atan2(Math.sin(a - Math.PI * 1.02), Math.cos(a - Math.PI * 1.02));
        if (Math.abs(ga) < 0.10) continue;
        for (var t = -1; t <= 1; t++) {
          var tx = Math.round(px - Math.sin(a) * t * 1.6), tz = Math.round(pz + Math.cos(a) * t * 1.6);
          var gy = Math.min(w.surfaceY(tx, tz), wy);
          for (var y = gy; y <= wy; y++) put(w, tx, y, tz, M.CREAM);
          if (((s + t) & 1) === 0) { put(w, tx, wy + 1, tz, M.CREAM); put(w, tx, wy + 2, tz, M.CREAM); }
        }
      }

      /* --- gatehouse: two flanking drums + arched passage --- */
      var gx = Math.round(cx + Math.cos(Math.PI * 1.02) * wrx);
      var gz = Math.round(cz + Math.sin(Math.PI * 1.02) * wrz);
      var gTop = tower(w, gx, gz - 8, 4, base, base + 24, M, { windows: 3 });
      roof(w, gx, gz - 8, 4, gTop + 3, M, 5, true);
      var gTop2 = tower(w, gx, gz + 8, 4, base, base + 24, M, { windows: 3 });
      roof(w, gx, gz + 8, 4, gTop2 + 3, M, 5, true);
      /* passage block spanning the gap, hollowed into a 5-wide tunnel */
      for (var y = base; y <= base + 16; y++) {
        for (var z = gz - 8; z <= gz + 8; z++) {
          for (var x = gx - 3; x <= gx + 3; x++) {
            var dx = x - gx, dz = z - gz;
            var inTun = Math.abs(dz) <= 2 && y <= base + 7 + (2 - Math.abs(dz)) * 0; /* flat lintel */
            if (Math.abs(dz) <= 2 && y >= base + 6) inTun = false;                  /* arch crown */
            put(w, x, y, z, inTun ? 0 : M.CREAM);
          }
        }
      }
      for (var xg = gx - 3; xg <= gx + 3; xg++) put(w, xg, base + 8, gz, M.AMBER);
      top = Math.max(top, base + 30);

      /* --- the great keep: broad asymmetric hall with corner turrets --- */
      var kx = cx + 5, kz = cz - 5, kh = 38;
      platform(w, kx, kz, 13, base, M.CREAM);
      for (var y = base; y <= base + kh; y++) {
        for (var z = kz - 7; z <= kz + 7; z++) {
          for (var x = kx - 8; x <= kx + 8; x++) {
            var edge = Math.abs(x - kx) >= 7 || Math.abs(z - kz) >= 6;
            if (!edge) { if (y < base + kh - 1) { put(w, x, y, z, 0); } continue; }
            put(w, x, y, z, M.CREAM);
          }
        }
      }
      /* hall interior floors + amber clerestory */
      for (var fl = 1; fl <= 3; fl++) {
        var fy = base + Math.round(kh * fl / 4);
        for (var z = kz - 5; z <= kz + 5; z++) for (var x = kx - 6; x <= kx + 6; x++) put(w, x, fy, z, M.TIMBER);
      }
      for (var f = 0; f < 3; f++) {
        var wy2 = base + 8 + f * 10;
        for (var xw = kx - 5; xw <= kx + 5; xw += 4) { put(w, xw, wy2, kz - 7, M.AMBER); put(w, xw, wy2 + 1, kz - 7, M.AMBER); }
      }
      /* keep roof: steep teal pyramid over the hall */
      for (var rr = 8; rr >= 0; rr--) {
        var ry = base + kh + 1 + (8 - rr);
        for (var z = kz - rr; z <= kz + rr; z++) {
          for (var x = kx - rr; x <= kx + rr; x++) {
            if (Math.max(Math.abs(x - kx), Math.abs(z - kz)) <= rr) put(w, x, ry, z, M.ROOF);
          }
        }
      }
      var kTop = base + kh + 9;
      for (var s2 = 1; s2 <= 5; s2++) put(w, kx, kTop + s2, kz, M.GOLD);
      for (var i = 1; i <= 5; i++) put(w, kx + i, kTop + 5, kz, M.SCARLET);
      top = Math.max(top, kTop + 5);

      /* corner turrets on the keep */
      var tur = [[-8, -7, 16], [8, -7, 20], [-8, 7, 14], [8, 7, 22]];
      for (var ti = 0; ti < tur.length; ti++) {
        var txx = kx + tur[ti][0], tzz = kz + tur[ti][1], th = tur[ti][2];
        var tt = tower(w, txx, tzz, 3, base, base + th, M, { shape: 'square', shell: 1.2, windows: 2 });
        roof(w, txx, tzz, 3, tt + 3, M, 4, ti % 2 === 0);
        top = Math.max(top, tt + 3 + 4 + 4);
      }
      /* buttresses bracing the keep */
      buttress(w, kx - 8, kz - 4, -1, 0, base, 14, M);
      buttress(w, kx + 8, kz + 4, 1, 0, base, 14, M);
      buttress(w, kx - 4, kz - 7, 0, -1, base, 12, M);
      buttress(w, kx + 4, kz + 7, 0, 1, base, 12, M);

      /* --- the great tower: tallest, slender, hollow with a spiral stair --- */
      var tx = cx + 17, tz = cz + 11, tH = 62;
      var gt = tower(w, tx, tz, 4, base - 2, base + tH, M, { shell: 1.4, windows: 6 });
      /* spiral stair inside the shaft */
      var steps = tH - 4;
      for (var i2 = 0; i2 <= steps; i2++) {
        var ang = i2 * 0.42;
        var sx = Math.round(tx + Math.cos(ang) * 2.4), sz = Math.round(tz + Math.sin(ang) * 2.4);
        put(w, sx, base - 1 + i2, sz, M.CREAM);
      }
      roof(w, tx, tz, 5, gt + 3, M, 9, true);
      top = Math.max(top, gt + 3 + 5 + 9);

      /* --- asymmetric satellite towers of varied height --- */
      var sats = [
        [-13, 19, 3, 34], [21, -15, 3, 44], [-19, -17, 4, 27],
        [3, 24, 2, 50], [-22, 4, 3, 22], [14, 24, 3, 30], [-6, -22, 3, 36]
      ];
      for (var si = 0; si < sats.length; si++) {
        var sxp = cx + sats[si][0], szp = cz + sats[si][1], sr = sats[si][2], sh = sats[si][3];
        platform(w, sxp, szp, sr + 2, base, M.CREAM);
        var st = tower(w, sxp, szp, sr, base, base + sh, M, { windows: Math.max(2, sh >> 4) });
        roof(w, sxp, szp, sr + 1, st + 3, M, 4 + (si % 3), si % 2 === 0);
        top = Math.max(top, st + 3 + sr + 1 + 4 + (si % 3));
        if (si % 3 === 0) buttress(w, sxp + sr, szp, 1, 0, base, 8, M);
      }

      /* --- chapel with a low steep roof and a slim spire --- */
      var chx = cx - 8, chz = cz + 3;
      platform(w, chx, chz, 7, base, M.CREAM);
      for (var y = base; y <= base + 13; y++) {
        for (var z = chz - 3; z <= chz + 3; z++) {
          for (var x = chx - 4; x <= chx + 4; x++) {
            var ed = Math.abs(x - chx) >= 3 || Math.abs(z - chz) >= 2;
            if (ed) put(w, x, y, z, M.CREAM); else put(w, x, y, z, 0);
          }
        }
      }
      for (var xw2 = chx - 2; xw2 <= chx + 2; xw2 += 2) { put(w, xw2, base + 7, chz - 3, M.AMBER); put(w, xw2, base + 6, chz + 3, M.AMBER); }
      for (var rr2 = 4; rr2 >= 0; rr2--) discFill(w, chx, chz, rr2, base + 14 + (4 - rr2), M.ROOF);
      for (var s3 = 1; s3 <= 6; s3++) put(w, chx, base + 19 + s3, chz, M.GOLD);
      put(w, chx + 1, base + 24, chz, M.SCARLET); put(w, chx + 2, base + 24, chz, M.SCARLET);
      top = Math.max(top, base + 25);

      /* --- courtyard: gate -> keep door, 5 wide paving + steps --- */
      var doorX = kx - 8, doorZ = kz;
      for (var y2 = base; y2 <= base + 6; y2++) { put(w, doorX, y2, doorZ - 1, 0); put(w, doorX, y2, doorZ, 0); put(w, doorX, y2, doorZ + 1, 0); }
      var yard = [];
      for (var q = 0; q <= 10; q++) {
        var t2 = q / 10;
        yard.push({ x: gx + (doorX - gx) * t2, z: gz + (doorZ - gz) * t2, y: base });
      }
      route(w, yard, 5, M.CREAM);
      /* a short flight down to the lower terrace + well */
      var lower = [];
      for (var q2 = 0; q2 <= 6; q2++) {
        var t3 = q2 / 6;
        lower.push({ x: doorX + (cx + 12 - doorX) * t3, z: doorZ + (cz + 20 - doorZ) * t3, y: base - Math.round(t3 * 5) });
      }
      route(w, lower, 4, M.CREAM);
      for (var yw = base - 5; yw <= base - 2; yw++) put(w, cx + 12, yw, cz + 20, M.ROCK);
      put(w, cx + 12, base - 1, cz + 20, M.AMBER);

      w.citadel = { x: cx, z: cz, base: base, top: top, gate: { x: gx, z: gz }, keep: { x: kx, z: kz }, great: { x: tx, z: tz } };
    }
  };

  /* ===================== BRIDGE, LANDINGS & PATHS ===================== */
  var bridgeWorks = {
    build: function (w) {
      var M = W_(), b = w.bridge;
      var deckY = b.y;                       /* top solid voxel of the walkway */
      var halfW = 3;                         /* 7 voxels deck => 5 clear between rails */
      var z0 = b.z0 - 5, z1 = b.z1 + 5;
      var bays = 5;
      var span = b.z1 - b.z0;
      var pierZ = [];
      for (var k = 0; k <= bays; k++) pierZ.push(b.z0 + span * k / bays);
      var springY = deckY - 9;               /* arch springing line */
      var crownY = deckY - 3;                /* arch crown just under the deck */

      for (var z = z0; z <= z1; z++) {
        /* nearest pier? */
        var onPier = false, bayC = 0, bayS = 1;
        for (var k2 = 1; k2 < bays; k2++) {
          if (Math.abs(z - Math.round(pierZ[k2])) <= 1) onPier = true;
        }
        if (!onPier) {
          /* find enclosing bay */
          for (var k3 = 0; k3 < bays; k3++) {
            var za = pierZ[k3], zb = pierZ[k3 + 1];
            if (z >= za && z <= zb) { bayC = (za + zb) * 0.5; bayS = (zb - za) * 0.5 - 1; break; }
          }
        }
        var ground = Math.min(w.surfaceY(b.x, z), deckY);
        for (var x = b.x - halfW; x <= b.x + halfW; x++) {
          if (onPier) {
            for (var y = ground; y <= deckY; y++) put(w, x, y, z, M.ROCK);
          } else {
            var t = Math.max(-1, Math.min(1, (z - bayC) / Math.max(1, bayS)));
            var curve = springY + (crownY - springY) * Math.sqrt(Math.max(0, 1 - t * t));
            for (var y2 = Math.max(ground, Math.ceil(curve)); y2 <= deckY; y2++) put(w, x, y2, z, M.ROCK);
          }
        }
        /* railings both edges, with gaps at the piers for a rhythmic silhouette */
        for (var side = -1; side <= 1; side += 2) {
          var rx = b.x + side * halfW;
          /* balustrade: low curb everywhere, merlon block at each pier bay */
          put(w, rx, deckY + 1, z, M.CREAM);
          if (onPier || ((z & 3) === 0)) put(w, rx, deckY + 2, z, M.CREAM);
        }
      }
      /* deck paving cap + lanterns at the piers */
      for (var z2 = z0; z2 <= z1; z2++) {
        for (var x2 = b.x - halfW; x2 <= b.x + halfW; x2++) put(w, x2, deckY, z2, M.CREAM);
      }
      for (var k4 = 1; k4 < bays; k4++) {
        var pz = Math.round(pierZ[k4]);
        put(w, b.x - halfW, deckY + 3, pz, M.AMBER);
        put(w, b.x + halfW, deckY + 3, pz, M.AMBER);
      }

      /* --- landings: keep the reserved platforms, add stair flights --- */
      var gN = w.surfaceY(b.x, b.z1 + 12);
      var gS = w.surfaceY(b.x, b.z0 - 12);
      route(w, [
        { x: b.x, z: b.z1 + 5, y: deckY }, { x: b.x, z: b.z1 + 9, y: deckY },
        { x: b.x + 4, z: b.z1 + 14, y: Math.max(gN, deckY - 3) },
        { x: b.x + 10, z: b.z1 + 18, y: gN }
      ], 5, M.CREAM);
      route(w, [
        { x: b.x, z: b.z0 - 5, y: deckY }, { x: b.x, z: b.z0 - 9, y: deckY },
        { x: b.x - 5, z: b.z0 - 14, y: Math.max(gS, deckY - 3) },
        { x: b.x - 12, z: b.z0 - 18, y: gS }
      ], 5, M.CREAM);

      w.bridgeDeck = { x: b.x, y: deckY, z0: b.z0, z1: b.z1, halfWidth: halfW, arches: bays };
      AW.paths.connect(w);
    }
  };

  /* ------------------------- footpath network ------------------------- */
  var paths = {
    points: [],
    /* dry-ground routes: bridge landings <-> shores <-> overlook <-> gate.
       Waypoints are recorded AFTER grading so the list describes what a
       walker would actually step on. */
    connect: function (w) {
      var M = W_(), b = w.bridge, deckY = w.bridgeDeck.y;
      var hl = w.headland;

      /* north landing -> north shore -> west headland slope -> gate.
         Follows the dry north bank (z<=170) around the promontory tip, then
         climbs the headland's west shoulder to the gate. */
      var north = [
        { x: b.x + 12, z: b.z1 + 20 }, { x: b.x + 30, z: b.z1 + 14 },
        { x: b.x + 58, z: b.z1 + 8 }, { x: b.x + 84, z: b.z1 + 4 },
        { x: 232, z: 196 }, { x: 212, z: 190 }, { x: 198, z: 178 },
        { x: 196, z: 162 }, { x: 198, z: 148 }, { x: hl.x - 42, z: hl.z + 22 },
        { x: hl.x - 32, z: hl.z + 12 }
      ];
      var climb = [];
      var cFrom = { x: 198, z: 150 }, cTo = { x: w.citadel.gate.x - 8, z: w.citadel.gate.z };
      for (var c = 0; c <= 60; c++) {
        var t = c / 60;
        climb.push({
          x: cFrom.x + (cTo.x - cFrom.x) * t,
          z: cFrom.z + (cTo.z - cFrom.z) * t
        });
      }
      route(w, north, 5, M.SAND);
      route(w, climb, 5, M.SAND);
      /* --- approach ramp: graded from the promenade shoulder to the gate --- */
      var ramp = [];
      for (var rc = 0; rc <= 14; rc++) {
        var rt = rc / 14;
        ramp.push({ x: 214 - 16 * rt, z: 172 - 22 * rt });
      }
      route(w, ramp, 6, M.SAND);
      push(ramp, 3);

      /* south landing -> south shore promenade -> stage-1 overlook footpath.
         Waypoints follow the DRY north bank eastward (z~93-98, terrain 22-25)
         then turn SOUTH-EAST down the east shore ridge to the stage-1
         overlook terminus (~298,166). The east shore climbs back up out of
         the lake around x~284-298, so descending along it is a gentle
         1-3 voxel grade. We deliberately AVOID the mid-valley basin so no
         segment cliffs across a sheer drop; route() grades the ribbon so the
         walker climbs it without jumping. */
      var st = w.path, endS = st[st.length - 1];
      var prom = [
        { x: b.x - 14, z: b.z0 - 16 }, { x: b.x + 16, z: b.z0 - 20 },
        { x: b.x + 52, z: b.z0 - 24 }, { x: b.x + 92, z: b.z0 - 28 },
        { x: 240, z: 93 }, { x: 262, z: 98 }, { x: 278, z: 112 },
        { x: 286, z: 132 }, { x: 292, z: 150 }, { x: endS.x, z: endS.z }
      ];
      route(w, prom, 5, M.SAND);

      function push(list, rid) {
        for (var i = 0; i < list.length; i++) {
          var p = list[i];
          paths.points.push({ x: p.x, z: p.z, y: w.surfaceY(Math.round(p.x), Math.round(p.z)), r: rid });
        }
      }
      push(north, 0); push(climb, 0); push(prom, 1); push(ramp, 3);
    }
  };

  /* pre-grade a polyline so waypoint heights exist before routing */
  function grade(w, list, width, mat) {
    for (var i = 0; i < list.length; i++) {
      var x = Math.round(list[i].x), z = Math.round(list[i].z);
      var t = w.surfaceY(x, z);
      if (list[i].y === undefined) list[i].y = t;
    }
  }

  /* ========================= AUTUMN LANDSCAPE ========================= */
  var flora = {
    build: function (w) {
      var M = W_(), N = AW.noise, s = w.seed;
      var sx = w.W, sz = w.D;
      var spawn = w.spawn, hl = w.headland;

      /* --- meadow patchwork over the valley grass --- */
      for (var z = 0; z < sz; z++) {
        for (var x = 0; x < sx; x++) {
          var t = w.surfaceY(x, z);
          if (t <= M.WL + 1) continue;
          var mat = w.get(x, t, z);
          if (mat !== M.GRASS) continue;
          var f = N.fbm(x * 0.02, z * 0.02, s ^ 0x77AA, 3);
          if (f > 0.48) { w.data[(t * sz + z) * sx + x] = M.MEADOW; }
        }
      }

      /* --- keep the vista, spawn, bridges and routes clear --- */
      var vistaA = { x: spawn.x, z: spawn.z }, vistaB = { x: hl.x, z: hl.z };
      function distSeg(px, pz, a, b) {
        var dx = b.x - a.x, dz = b.z - a.z;
        var l2 = dx * dx + dz * dz;
        var t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / l2));
        var qx = a.x + dx * t - px, qz = a.z + dz * t - pz;
        return Math.sqrt(qx * qx + qz * qz);
      }
      function clearOfRoutes(x, z, r) {
        for (var i = 0; i < paths.points.length; i++) {
          var dx = paths.points[i].x - x, dz = paths.points[i].z - z;
          if (dx * dx + dz * dz < (r + 4) * (r + 4)) return false;
        }
        return true;
      }
      function plantable(x, z, r) {
        if (x < 4 || z < 4 || x > sx - 5 || z > sz - 5) return false;
        var t = w.surfaceY(x, z);
        if (t <= M.WL + 1) return false;                       /* no trees in the lake */
        var dh = Math.sqrt((x - hl.x) * (x - hl.x) + (z - hl.z) * (z - hl.z));
        if (dh < 46) return false;                              /* citadel grounds */
        var db = Math.abs(x - w.bridge.x);
        if (db < 10 && z > w.bridge.z0 - 26 && z < w.bridge.z1 + 26) return false;
        var dsp = Math.sqrt((x - spawn.x) * (x - spawn.x) + (z - spawn.z) * (z - spawn.z));
        if (dsp < 12) return false;
        if (distSeg(x, z, vistaA, vistaB) < 15) return false;   /* central vista */
        if (!clearOfRoutes(x, z, r)) return false;
        return true;
      }

      /* --- clustered evergreens + amber maples on a jittered lattice --- */
      var planted = 0;
      var STEP = 9;
      for (var gz = 6; gz < sz - 6; gz += STEP) {
        for (var gx = 6; gx < sx - 6; gx += STEP) {
          var jx = gx + Math.round((N.hash2(gx, gz + s) - 0.5) * 7);
          var jz = gz + Math.round((N.hash2(gx + s, gz) - 0.5) * 7);
          var roll = N.hash2(jx * 13 + s, jz * 29 - s);
          /* clusters: density modulated by a slow field so groves group up */
          var field = N.fbm(jx * 0.01, jz * 0.01, s ^ 0x31C7, 3);
          if (roll > 0.30 + field * 0.55) continue;
          var h = 4 + Math.round(N.hash2(jx, jz * 3) * 4);
          if (!plantable(jx, jz, h)) continue;
          var base = w.surfaceY(jx, jz);
          if (N.hash2(jx * 7, jz * 5 + s) > 0.46) pine(w, jx, base, jz, h + 4 + Math.round(N.hash2(jx, jz) * 6));
          else maple(w, jx, base, jz, h);
          planted++;
          if (planted > 420) { gz = sz; break; }
        }
      }

      /* --- wildflowers on the meadow, boulders on the banks --- */
      for (var fz = 8; fz < sz - 8; fz += 3) {
        for (var fx = 8; fx < sx - 8; fx += 3) {
          var t2 = w.surfaceY(fx, fz);
          if (t2 <= M.WL + 1) continue;
          if (w.get(fx, t2, fz) !== M.MEADOW) continue;
          var hh = N.hash2(fx * 3 + s, fz * 7 - s);
          if (hh > 0.055) continue;
          if (Math.sqrt((fx - spawn.x) * (fx - spawn.x) + (fz - spawn.z) * (fz - spawn.z)) < 6) continue;
          var fm = hh < 0.02 ? M.SCARLET : (hh < 0.038 ? M.GOLD : M.AMBER);
          put(w, fx, t2 + 1, fz, fm);
        }
      }
      for (var bz = 10; bz < sz - 10; bz += 17) {
        for (var bx = 10; bx < sx - 10; bx += 19) {
          var ox = bx + Math.round((N.hash2(bx, bz + s) - 0.5) * 12);
          var oz = bz + Math.round((N.hash2(bx + s, bz) - 0.5) * 12);
          if (!plantable(ox, oz, 3)) continue;
          if (N.hash2(ox * 11, oz * 17) > 0.42) continue;
          boulder(w, ox, w.surfaceY(ox, oz), oz, 1 + Math.round(N.hash2(ox, oz) * 2));
        }
      }

      /* --- tiny cottages flanking the vista, both banks --- */
      var spots = [
        [Math.round(w.spawn.x - 74), Math.round(w.spawn.z - 46)],
        [Math.round(w.spawn.x - 128), Math.round(w.spawn.z - 96)],
        [Math.round(w.bridge.x + 52), Math.round(w.bridge.z1 + 34)],
        [Math.round(w.bridge.x - 40), Math.round(w.bridge.z0 - 40)]
      ];
      for (var ci = 0; ci < spots.length; ci++) {
        var px = spots[ci][0], pz = spots[ci][1];
        if (px < 12 || pz < 12 || px > sx - 12 || pz > sz - 12) continue;
        var py = w.surfaceY(px, pz);
        if (py <= M.WL + 1) continue;
        if (distSeg(px, pz, vistaA, vistaB) < 12) continue;
        cottage(w, px, py, pz, M, ci);
      }

      w.flora = { planted: planted };
    }
  };

  function pine(w, x, y, z, h) {
    var M = W_();
    for (var i = 0; i < 3; i++) put(w, x, y + i, z, M.TRUNK);
    var r = 1 + Math.round(h * 0.22);
    for (var l = 0; l < h; l++) {
      var rr = r * (1 - l / h) + 0.4;
      discFill(w, x, z, rr, y + 3 + l, M.PINE);
    }
    put(w, x, y + 3 + h, z, M.PINE);
  }

  function maple(w, x, y, z, h) {
    var M = W_();
    var th = 2 + Math.round(h * 0.35);
    for (var i = 0; i < th; i++) put(w, x, y + i, z, M.TRUNK);
    var r = 2 + Math.round(h * 0.30);
    for (var dz = -r; dz <= r; dz++) {
      for (var dx = -r; dx <= r; dx++) {
        for (var dy = -Math.round(r * 0.7); dy <= r; dy++) {
          var d = Math.sqrt(dx * dx + dz * dz + dy * dy * 1.6);
          if (d > r) continue;
          if (d < r - 1.4 && ((dx + dy + dz) & 3) === 0) continue;  /* airy canopy */
          put(w, x + dx, y + th + dy + Math.round(r * 0.5), z + dz, M.MAPLE);
        }
      }
    }
    put(w, x, y + th - 1, z, M.TRUNK);
  }

  function boulder(w, x, y, z, r) {
    var M = W_();
    for (var dy = 0; dy <= r + 1; dy++) {
      var rr = r + 0.6 - dy * 0.45;
      if (rr <= 0) break;
      discFill(w, x, z, rr, y + dy, M.ROCK);
    }
    discFill(w, x, z, r * 0.6, y + r + 1, M.MEADOW);
  }

  function cottage(w, x, y, z, M, variant) {
    var hw = 3 + (variant & 1), hd = 2 + ((variant >> 1) & 1), hh = 4 + (variant & 1);
    platform(w, x, z, hw + 2, y, M.MEADOW);
    for (var dy = 1; dy <= hh; dy++) {
      for (var dz = -hd; dz <= hd; dz++) {
        for (var dx = -hw; dx <= hw; dx++) {
          var edge = Math.abs(dx) === hw || Math.abs(dz) === hd;
          if (!edge) { put(w, x + dx, y + dy, z + dz, 0); continue; }
          /* timber frame corners + plaster walls */
          put(w, x + dx, y + dy, z + dz, (Math.abs(dx) === hw && Math.abs(dz) === hd) ? M.TIMBER : M.CREAM);
        }
      }
    }
    /* door + amber windows */
    put(w, x, y + 1, z - hd, 0); put(w, x, y + 2, z - hd, 0);
    put(w, x - 2, y + 2, z - hd, M.AMBER); put(w, x + 2, y + 2, z - hd, M.AMBER);
    put(w, x - hw, y + 2, z, M.AMBER); put(w, x + hw, y + 2, z, M.AMBER);
    /* steep thatch roof with an overhang and a chimney */
    for (var rr = hd + 1; rr >= 0; rr--) {
      var ry = y + hh + 1 + (hd + 1 - rr);
      for (var dz2 = -rr - 1; dz2 <= rr + 1; dz2++) {
        for (var dx2 = -hw - 1; dx2 <= hw + 1; dx2++) {
          if (Math.abs(dx2) <= hw + 1 && Math.abs(dz2) <= rr) put(w, x + dx2, ry, z + dz2, M.THATCH);
        }
      }
    }
    var topR = y + hh + hd + 2;
    for (var cy = 1; cy <= 4; cy++) put(w, x + hw - 1, topR + cy, z + 1, M.ROCK);
    put(w, x + hw - 1, topR + 4, z + 1, M.AMBER);
  }

  /* ============ FOREGROUND ART PASS: reflecting bay + arched crossing ============
     Stage-5 opening art. Carves a broad, SHALLOW turquoise reflecting basin in
     the lower-centre foreground (between the spawn overlook and the castle) and
     spans it with a graceful arched stone crossing whose arches stand OPEN over
     the water. Everything is graded to rest safely above the waterline and the
     whole pass runs AFTER citadel/bridgeWorks/flora, touching only foreground
     columns - the reserved bridge, spawn pad, physics volumes and footpath
     routes are all left exactly as they were. */
  var bay = {
    build: function (w) {
      var M = W_(), N = AW.noise, s = w.seed;
      /* Basin floor sits genuinely BELOW the water plane. The top voxel of a
         column is its solid cap, so the floor voxel must be < WL for the
         global water plane to flood the bay. bedY = WL - 3 leaves the surface
         voxel two cells under WL -> open water, not a dry sand pit. */
      var bedY = M.WL - 3;                 /* basin floor (3 voxels under WL) */
      var waterY = M.WL - 2;               /* surface cap: stays BELOW the water plane */

      /* ---- 1. the reflecting bay: a wide organic foreground basin ---- */
      /* centre biased toward the castle so the opening frame reads
         "water in the lower-centre between spawn and citadel" */
      var bx = Math.round(w.W * 0.545);
      var bz = Math.round(w.D * 0.715);
      var rx = 82, rz = 40;                /* half extents (x is the wide axis) */
      /* the reserved overlook pad (world.sculptOverlook) stands at voxel
         ~280,292; keep the basin clear of it so the spawn view is intact */
      var padX = 280, padZ = 292, padKeep = 16;

      /* soft-edged ellipse mask in [-1,1] with a little noise wobble */
      function bayMask(x, z) {
        var dx = (x - bx) / rx, dz = (z - bz) / rz;
        var d = Math.sqrt(dx * dx + dz * dz);
        /* wobble the rim so the shore is organic, not a perfect ellipse */
        d += (N.fbm(x * 0.03, z * 0.03, s ^ 0xB471, 2) - 0.5) * 0.16;
        return d;
      }
      function nearPad(x, z) {
        var ddx = x - padX, ddz = z - padZ;
        return ddx * ddx + ddz * ddz < padKeep * padKeep;
      }
      /* Keep the carved basin off the reserved footpath corridor. If the bay
         flooded a graded path column it would tear a sheer, submerged hole
         through a walkable ribbon (a 13-vox cliff at the shore). A path
         waypoint is a SPARSE sample of a wide graded ribbon, so protect a
         generous 12-voxel radius around every waypoint (and the stage-1
         overlook polyline) - the dry ribbon and its banks survive, open water
         spreads around them. */
      function nearRoute(w2, x, z) {
        var pts = (AW.paths && AW.paths.points) || [];
        for (var i = 0; i < pts.length; i++) {
          var ddx = pts[i].x - x, ddz = pts[i].z - z;
          if (ddx * ddx + ddz * ddz < 144) return true;   /* 12-voxel clearance */
        }
        /* also respect the stage-1 overlook footpath polyline */
        var pth = w2.path || [];
        for (var j = 0; j < pth.length; j++) {
          var ex = pth[j].x - x, ez = pth[j].z - z;
          if (ex * ex + ez * ez < 144) return true;        /* 12-voxel clearance */
        }
        return false;
      }

      var x0 = Math.max(2, bx - rx - 6), x1 = Math.min(w.W - 3, bx + rx + 6);
      var z0 = Math.max(2, bz - rz - 6), z1 = Math.min(w.D - 3, bz + rz + 6);
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          var d = bayMask(x, z);
          if (d > 1.18) continue;                       /* untouched dry land */
          if (nearPad(x, z)) continue;                  /* never cut the spawn pad */
          if (nearRoute(w, x, z)) continue;             /* never flood the footpath */
          /* 0 at centre rim -> 1 deep inside: grade down to the bed. The
             shallow shelf is capped to stay at/below the water plane so no
             dry sand ring rises ABOVE the waterline; deep interior reaches
             bedY so the water plane floods it (genuinely submerged). */
          var inside = Math.max(0, Math.min(1, (1.0 - d) / 0.55));
          if (inside <= 0) continue;
          var floor = Math.round(bedY + (1 - inside) * 3);   /* gentle bowl */
          if (floor > waterY) floor = waterY;                /* shelf never dries above water */
          var t = w.surfaceY(x, z);
          if (t > floor) {
            /* excavate down to the bed, then re-cap with sand up to the
               submerged surface so the shallows read turquoise rather than
               raw rock - but never above the water plane */
            for (var yy = t; yy > floor; yy--) {
              put(w, x, yy, z, 0);
            }
            put(w, x, floor, z, M.SAND);
            for (var wy = floor + 1; wy <= waterY; wy++) put(w, x, wy, z, M.SAND);
          }
          w.markDirty(x, z);
        }
      }

      /* ---- 2. the arched stone crossing over the bay ---- */
      /* A low viaduct crossing the water, aligned N->S (its long axis follows
         the camera sight-line toward the castle) so it frames the view. */
      var vx = Math.round(w.W * 0.545);          /* crossing centre x */
      var deckY = M.WL + 6;                       /* walkable top solid voxel */
      var czA = Math.round(bz - rz - 6);          /* start on the near bank */
      var czB = Math.round(bz + rz + 6);          /* end on the far bank   */
      var halfW = 3;                              /* 7 wide deck, 5 clear     */
      var arches = 5;
      var spanZ = czB - czA;
      var springY = deckY - 8;                    /* arch springing line */
      var crownY = deckY - 2;                     /* arch crown under deck */
      var pierZ = [];
      for (var k = 0; k <= arches; k++) pierZ.push(czA + spanZ * k / arches);

      for (var zz = czA; zz <= czB; zz++) {
        var onPier = false;
        for (var k2 = 1; k2 < arches; k2++) {
          if (Math.abs(zz - Math.round(pierZ[k2])) <= 1) { onPier = true; break; }
        }
        /* enclosing bay centre/half-span for the arch curve */
        var bayC = (czA + czB) * 0.5, bayS = 1;
        if (!onPier) {
          for (var k3 = 0; k3 < arches; k3++) {
            var za = pierZ[k3], zb = pierZ[k3 + 1];
            if (zz >= za && zz <= zb) { bayC = (za + zb) * 0.5; bayS = Math.max(1, (zb - za) * 0.5 - 1); break; }
          }
        }
        var ground = Math.min(w.surfaceY(vx, zz), deckY);
        for (var xx = vx - halfW; xx <= vx + halfW; xx++) {
          /* Clear any terrain standing ABOVE the deck line first, so the deck
             is the true walking surface and never a buried ledge under a high
             bank (the old code only filled, leaving a sheer bank wall at the
             deck ends). Only the deck corridor is cut - the surrounding banks
             are untouched. */
          for (var yc0 = w.surfaceY(xx, zz); yc0 > deckY; yc0--) put(w, xx, yc0, zz, 0);
          if (onPier) {
            for (var y = ground; y <= deckY; y++) put(w, xx, y, zz, M.ROCK);
          } else {
            var tt = Math.max(-1, Math.min(1, (zz - bayC) / bayS));
            var curve = springY + (crownY - springY) * Math.sqrt(Math.max(0, 1 - tt * tt));
            /* only build the stone ABOVE the arch curve -> open arch below */
            for (var y2 = Math.max(ground, Math.ceil(curve)); y2 <= deckY; y2++) {
              put(w, xx, y2, zz, M.ROCK);
            }
          }
          w.markDirty(xx, zz);
        }
        /* low curbs both edges for silhouette + safety */
        put(w, vx - halfW, deckY + 1, zz, M.CREAM);
        put(w, vx + halfW, deckY + 1, zz, M.CREAM);
      }
      /* deck paving cap + amber lanterns on the piers */
      for (var zc = czA; zc <= czB; zc++) {
        for (var xc = vx - halfW; xc <= vx + halfW; xc++) put(w, xc, deckY, zc, M.CREAM);
      }
      for (var k4 = 1; k4 < arches; k4++) {
        var pz = Math.round(pierZ[k4]);
        put(w, vx - halfW, deckY + 3, pz, M.AMBER);
        put(w, vx + halfW, deckY + 3, pz, M.AMBER);
      }

      /* feathered graded ramps blending the deck ends into BOTH banks. The
         banks at the deck ends sit well ABOVE the low deck (north ~36-39,
         south ~48-51 vs deck 22), so a ramp that only eases DOWN to the
         waterline would leave a sheer 14-29 voxel wall where the deck meets
         the bank. Instead each ramp walks the walker from the flat deck up to
         the local bank height in <=3-voxel steps over a long graded run, so
         the crossing is climbable at both ends with no sheer dirt face. */
      function ramp(zEnd, dirZ) {
        /* Sample the bank a little further out so the ramp eases into stable
           ground rather than a single noisy column. */
        var bankY = w.surfaceY(vx, zEnd + dirZ * 10);
        if (bankY < deckY) bankY = deckY;              /* never dig below deck */
        var stepsN = 26;
        /* The bank can rise almost vertically off the water (a sheer dirt lip
           right at the deck end). Walk the walker from the flat deck up to the
           bank in <=3-voxel steps over a long run that starts AT the deck end
           column and steps OUTWARD, cutting any terrain higher than the ramp
           so the grade always reads. This replaces the old ease-down-to-
           waterline ramp that left a 14-28 voxel sheer wall at both ends. */
        for (var i = 0; i <= stepsN; i++) {
          var ft = i / stepsN;
          var e = ft * ft * (3 - 2 * ft);             /* smoothstep ease */
          var ry = Math.round(deckY + (bankY - deckY) * e);
          var rzp = zEnd + dirZ * i;                   /* start on the deck lip */
          for (var xr = vx - halfW; xr <= vx + halfW; xr++) {
            var gt = w.surfaceY(xr, rzp);
            if (gt < ry) {
              for (var yr = gt + 1; yr <= ry; yr++) put(w, xr, yr, rzp, M.ROCK);
              put(w, xr, ry, rzp, M.CREAM);
            } else if (gt > ry) {
              for (var yc = gt; yc > ry; yc--) put(w, xr, yc, rzp, 0);
              put(w, xr, ry, rzp, M.CREAM);
            }
            w.markDirty(xr, rzp);
          }
        }
      }
      ramp(czA, -1);
      ramp(czB, +1);

      /* ---- 3. autumn foliage framing the scene edges ---- */
      /* Dense maples/pines hug the near + side borders of the view so the
         opening frame is framed by warm autumn colour. The old flora pass
         already planted trees on the world lattice (STEP 9 with jitter), so
         planting ON the lattice would almost always collide with an existing
         trunk/canopy and be skipped - instead we search a jittered lattice
         and accept any column whose air is still clear, in dense bands along
         the south, west and east edges. Kept clear of the bay, the crossing
         deck, the spawn pad and the central castle sight-line. */
      var spawn = w.spawn, hl = w.headland;
      function distSeg2(px, pz, ax, az, bx2, bz2) {
        var dx = bx2 - ax, dz = bz2 - az;
        var l2 = dx * dx + dz * dz || 1;
        var tp = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
        var qx = ax + dx * tp - px, qz = az + dz * tp - pz;
        return Math.sqrt(qx * qx + qz * qz);
      }
      var sightA = { x: spawn.x, z: spawn.z }, sightB = { x: hl.x, z: hl.z };
      /* the poster overlook's eye pad: its own view corridor must stay clear
         so the framing foliage never blocks the opening frame */
      var OVx = 280, OVz = 292;
      function edgePlantable(x, z, airReq) {
        if (x < 3 || z < 3 || x > w.W - 4 || z > w.D - 4) return false;
        var t = w.surfaceY(x, z);
        if (t <= M.WL + 1) return false;                       /* not in water */
        if (bayMask(x, z) < 1.02) return false;                /* keep the bay open */
        if (Math.abs(x - vx) < halfW + 5 && z > czA - 12 && z < czB + 12) return false;  /* the crossing */
        /* sight-line: the poster overlook's own view corridor (eye at the pad
           toward the citadel) must stay clear; other corridors use 16 */
        var sightLim = (airReq || 12) < 12 ? 7 : 16;
        if (distSeg2(x, z, OVx, OVz, sightB.x, sightB.z) < sightLim) return false;
        if (distSeg2(x, z, sightA.x, sightA.z, sightB.x, sightB.z) < sightLim) return false;
        if (nearPad(x, z)) return false;                       /* spawn pad */
        var dh = Math.sqrt((x - hl.x) * (x - hl.x) + (z - hl.z) * (z - hl.z));
        if (dh < 44) return false;                             /* citadel grounds */
        /* air above must be clear enough for the new tree: the column must be
           free of walls/foliage ABOVE its surface (existing slim trunks or
           canopy skirts are fine - the new trunk simply passes through) */
        var need = (airReq || 12);
        for (var ay = t + 1; ay <= t + need; ay++) if (solidAt(w, x, ay, z)) return false;
        return true;
      }
      var planted = 0;
      /* THREE bands: the immediate foreground strip just in front of the pad
         (frames the bottom of the opening frame), plus the west/east edges */
      var bands = [
        { axis: 'z', fixed: 298, lo: 246, hi: 330 },            /* foreground strip */
        { axis: 'x', fixed: 7, lo: w.D * 0.42, hi: w.D - 5 },   /* west edge  */
        { axis: 'x', fixed: w.W - 7, lo: w.D * 0.42, hi: w.D - 5 } /* east edge */
      ];
      /* candidates are collected FIRST and planted only after every clearance
         test has run, so a new canopy never invalidates a neighbour's checks */
      var cands = [];
      for (var bi = 0; bi < bands.length; bi++) {
        var band = bands[bi];
        for (var gI = band.lo; gI <= band.hi; gI += 5) {
          /* jitter +-3 so we slip between the existing flora lattice */
          var ex = band.axis === 'z' ? gI + Math.round((N.hash2(gI, bi + s) - 0.5) * 6)
            : band.fixed + Math.round((N.hash2(bi * 31, gI + s) - 0.5) * 4);
          var ez = band.axis === 'z' ? band.fixed + Math.round((N.hash2(bi * 17, gI + s) - 0.5) * 4)
            : gI + Math.round((N.hash2(gI, bi + 9 + s) - 0.5) * 6);
          var roll = N.hash2(ex * 13 + s, ez * 29 - s);
          if (roll > 0.80) continue;                            /* leave gaps */
          /* the foreground strip only tolerates slim trunks + low canopies so
             it never blocks the bay view: require air for 7 voxels above */
          var airN = bi === 0 ? 7 : 12;
          if (!edgePlantable(ex, ez, airN)) continue;
          cands.push([ex, ez, bi === 0]);
        }
      }
      /* spacing pass: keep candidates >=4 voxels apart (trees overlap
         canopies naturally), then plant. The trim clears the FULL column
         above the terrain surface so the new trunk/canopy always read. */
      var taken = [];
      for (var ci = 0; ci < cands.length; ci++) {
        var cx2 = cands[ci][0], cz2 = cands[ci][1], tooClose = false;
        for (var ti = 0; ti < taken.length; ti++) {
          var tdx = taken[ti][0] - cx2, tdz = taken[ti][1] - cz2;
          if (tdx * tdx + tdz * tdz < 16) { tooClose = true; break; }
        }
        if (tooClose) continue;
        taken.push([cx2, cz2]);
        /* find the terrain surface (ignore any existing foliage on top) */
        var terrain = 0;
        for (var yy3 = w.H - 1; yy3 >= 0; yy3--) {
          var mv = w.get(cx2, yy3, cz2);
          if (mv === M.GRASS || mv === M.DIRT || mv === M.ROCK || mv === M.SAND ||
            mv === M.MEADOW) { terrain = yy3; break; }
        }
        for (var ty2 = terrain + 1; ty2 < w.H; ty2++) put(w, cx2, ty2, cz2, 0);
        var cbase = terrain;
        var chh = 5 + Math.round(N.hash2(cx2, cz2 * 3) * 4);
        /* mostly amber maples for the autumn frame, some evergreens */
        if (N.hash2(cx2 * 7, cz2 * 5 + s) > 0.34) maple(w, cx2, cbase, cz2, chh);
        else pine(w, cx2, cbase, cz2, chh + 3);
        planted++;
      }

      /* --- the south overlook's own framing grove: a tight arc of amber
         maples + pines flanking the poster view, just left and right of the
         pad. These columns sit BESIDE the sight cone (not in it), so they
         frame the opening frame without ever blocking the bay or castle. --- */
      var groveR = 13, groveN = 14, ga0 = -0.5, ga1 = 0.5;      /* radians either side of -Z... use E/W flanks */
      for (var gi = 0; gi < groveN; gi++) {
        var side = gi % 2 === 0 ? 1 : -1;                        /* alternate E / W flank */
        var frac = Math.floor(gi / 2) / Math.max(1, (groveN >> 1) - 1);
        var ang = (-0.9 + frac * 1.8) * side;                    /* spread along the shore */
        var gx2 = Math.round(padX + Math.cos(ang) * groveR * side + side * 10);
        var gz2 = Math.round(padZ + 6 + Math.sin(ang) * 5);
        if (!edgePlantable(gx2, gz2, 8)) continue;
        var gbase = w.surfaceY(gx2, gz2);
        var ghh = 6 + Math.round(N.hash2(gx2, gz2) * 4);
        if (N.hash2(gx2 * 3, gz2 * 7) > 0.4) maple(w, gx2, gbase, gz2, ghh);
        else pine(w, gx2, gbase, gz2, ghh + 3);
        planted++;
      }

      w.bay = { x: bx, z: bz, rx: rx, rz: rz, bed: bedY, crossing: { x: vx, deck: deckY, z0: czA, z1: czB, arches: arches }, framed: planted };
    }
  };

  AW.citadel = citadel;
  AW.bridgeWorks = bridgeWorks;
  AW.paths = paths;
  AW.flora = flora;
  AW.bay = bay;
})(typeof globalThis !== 'undefined' ? globalThis : window);