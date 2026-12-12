/* Amberwatch - stage 3 backdrop: painterly layered jagged mountain silhouettes.
   Three rings of low-poly peaks at increasing distance, flat-shaded with
   per-facet colored rock, noise-jagged snowcaps and a per-layer haze tint
   baked into vertex colors (atmospheric perspective without touching the
   terrain fog). One Group, ~6k triangles, no textures.
   Attaches to AW.mountains.build(center, opts). */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  /* layer bands: distance from world center, peak height range, haze amount.
     Colours read as distant blue-purple alpine ridges dissolving into a warm
     peach sunset haze (atmospheric perspective). */
  var LAYERS = [
    { r: 300, h: [46, 96], haze: 0.34, seg: 10, peaks: 26 },
    { r: 470, h: [70, 150], haze: 0.54, seg: 9, peaks: 22 },
    { r: 680, h: [110, 240], haze: 0.74, seg: 8, peaks: 18 }
  ];

  var SNOW = [0.97, 0.95, 0.95];          /* cool-tinted snowcaps under sunset light */
  var ROCK = [0.24, 0.25, 0.38];          /* cool blue-violet alpine ridge rock */
  var ROCK_WARM = [0.38, 0.33, 0.46];     /* violet-warm facet variation */
  var ROCK_COOL = [0.19, 0.23, 0.40];     /* deep blue-violet shadow facets */
  var HAZE = [0.91, 0.72, 0.70];          /* warm peach-sky tint the peaks melt into */
  var SKIRT = [0.26, 0.26, 0.40];         /* the hidden lower mass of each ridge */

  function mix3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  /* one jagged peak: radial rings, radius jittered per angle+height so the
     silhouette reads as torn paper rather than a smooth cone */
  function peak(rnd, seg, rings, h, r, out) {
    var jag = [], a, i, k;
    for (i = 0; i < seg; i++) jag.push(0.62 + rnd() * 0.78);
    /* vertical spine offsets give the ridge a leaning, asymmetric profile */
    var lean = [(rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5];
    var snowOff = (rnd() - 0.35) * 0.16;
    var verts = [];   /* ring-major positions */
    /* hidden skirt ring far below the base so the ridge mass reaches well past
       the world edge and no orange horizon gap shows under the peaks */
    var skirtY = -h * 1.4;
    for (i = 0; i < seg; i++) {
      var ang0 = (i / seg) * Math.PI * 2 + 0.2;
      var rr0 = r * (1.25 + rnd() * 0.35) * jag[i];
      verts.push([
        Math.cos(ang0) * rr0, skirtY, Math.sin(ang0) * rr0, 0, ang0
      ]);
    }
    for (k = 0; k <= rings; k++) {
      var t = k / rings;
      /* non-linear profile: steep near the base, ragged near the summit */
      var prof = Math.pow(1 - t, 0.72);
      var ringR = r * prof * (1 + 0.22 * Math.sin(t * 7.0 + k * 1.7));
      var yy = h * t;
      for (i = 0; i < seg; i++) {
        var ang = (i / seg) * Math.PI * 2 + 0.2;
        var rr = ringR * jag[i] * (1 + (rnd() - 0.5) * 0.18);
        verts.push([
          Math.cos(ang) * rr + lean[0] * h * t,
          yy,
          Math.sin(ang) * rr + lean[1] * h * t,
          t, ang
        ]);
      }
    }
    /* emit flat triangles (non-indexed) so every facet keeps its own normal */
    function tri(p0, p1, p2) {
      out.pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
      /* facet color from height above the (jagged) snowline + facet hash */
      var ty = (p0[3] + p1[3] + p2[3]) / 3;
      var ax = (p0[0] + p1[0] + p2[0]) / 3, az = (p0[2] + p1[2] + p2[2]) / 3;
      var nl = Math.sqrt(ax * ax + az * az) || 1;
      var sunward = 0.5 + 0.5 * ((-ax / nl) * 0.55 + (-az / nl) * 0.83);
      var snowY = 0.34 + snowOff + (rnd() - 0.5) * 0.06;
      var snowy = ty > snowY + (rnd() - 0.5) * 0.12;
      var base;
      if (snowy) {
        base = mix3(SNOW, ROCK_COOL, 0.10 + 0.16 * (1 - sunward));
        base = mix3(base, [1.0, 0.86, 0.74], 0.30 * sunward);
      } else {
        base = mix3(ROCK, rnd() > 0.5 ? ROCK_WARM : ROCK_COOL, 0.35 + rnd() * 0.5);
        base = mix3(base, [1.0, 0.88, 0.72], 0.22 * sunward);
      }
      for (var v = 0; v < 3; v++) out.col.push(base[0], base[1], base[2]);
    }
    /* ring 0 is the hidden skirt; the real silhouette rings are 1..rings+1 */
    for (k = 0; k <= rings; k++) {
      for (i = 0; i < seg; i++) {
        var i2 = (i + 1) % seg;
        var a0 = verts[(k + 1) * seg + i], b0 = verts[(k + 1) * seg + i2];
        var a1 = verts[k * seg + i], b1 = verts[k * seg + i2];
        /* the lowest band (skirt -> base) is hidden mass: keep it dark blue */
        if (k === 0) {
          out.pos.push(a0[0], a0[1], a0[2], b0[0], b0[1], b0[2], a1[0], a1[1], a1[2]);
          out.col.push(SKIRT[0], SKIRT[1], SKIRT[2], SKIRT[0], SKIRT[1], SKIRT[2],
            SKIRT[0], SKIRT[1], SKIRT[2]);
          out.pos.push(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b1[0], b1[1], b1[2]);
          out.col.push(SKIRT[0], SKIRT[1], SKIRT[2], SKIRT[0], SKIRT[1], SKIRT[2],
            SKIRT[0], SKIRT[1], SKIRT[2]);
          continue;
        }
        tri(a0, b0, b1);
        tri(a0, b1, a1);
      }
    }
    /* cap the summit with a small fan so nothing shows through gaps */
    var topRing = (rings + 1) * seg;
    for (i = 0; i < seg; i++) {
      var c = verts[topRing + i], n2 = verts[topRing + ((i + 1) % seg)];
      var apex = [lean[0] * h, h * 1.02, lean[1] * h, 1, 0];
      tri(apex, c, n2);
    }
  }

  function build(center, opts) {
    opts = opts || {};
    var T = g.THREE;
    var seed = (opts.seed === undefined) ? 913377 : opts.seed;
    var rnd = AW.noise.mulberry32(seed);
    var group = new T.Group();
    group.name = 'aw-mountains';

    for (var L = 0; L < LAYERS.length; L++) {
      var cfg = LAYERS[L];
      var out = { pos: [], col: [] };
      for (var p = 0; p < cfg.peaks; p++) {
        var ang = (p / cfg.peaks) * Math.PI * 2 + rnd() * 0.12;
        var rad = cfg.r * (0.88 + rnd() * 0.26);
        var h = cfg.h[0] + rnd() * (cfg.h[1] - cfg.h[0]);
        var r = h * (0.55 + rnd() * 0.45);
        var before = out.pos.length;
        peak(rnd, cfg.seg, 5 + (L === 0 ? 1 : 0), h, r, out);
        /* translate this peak into place on its ring */
        var px = Math.cos(ang) * rad, pz = Math.sin(ang) * rad;
        var py = -6 - L * 2;
        for (var q = before; q < out.pos.length; q += 3) {
          out.pos[q] += px; out.pos[q + 1] += py; out.pos[q + 2] += pz;
        }
      }
      /* bake haze: every facet drifts toward the sky tint with layer depth */
      for (var c = 0; c < out.col.length; c += 3) {
        var m = mix3([out.col[c], out.col[c + 1], out.col[c + 2]], HAZE, cfg.haze);
        out.col[c] = m[0]; out.col[c + 1] = m[1]; out.col[c + 2] = m[2];
      }
      var geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(new Float32Array(out.pos), 3));
      geo.setAttribute('color', new T.BufferAttribute(new Float32Array(out.col), 3));
      geo.computeVertexNormals();   /* flat facets: verts are unshared */
      geo.computeBoundingSphere();
      var mat = new T.MeshLambertMaterial({
        vertexColors: true,
        fog: false,
        side: T.FrontSide
      });
      var mesh = new T.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.position.set(center.x, 0, center.z);
      mesh.updateMatrix();
      mesh.renderOrder = -100;
      mesh.name = 'aw-mountains-L' + L;
      group.add(mesh);
    }
    return group;
  }

  AW.mountains = { build: build, LAYERS: LAYERS };
})(typeof globalThis !== 'undefined' ? globalThis : window);