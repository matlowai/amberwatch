/* Amberwatch - seeded noise & PRNG utilities (classic script, no deps).
   Attaches to global AW.noise. Deterministic for a given seed. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  function mulberry32(a) {
    a |= 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* integer hash -> [0,1) */
  function hash2(x, y) {
    var h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function fade(t) { return t * t * (3 - 2 * t); }

  /* 2D value noise in [0,1) */
  function noise2(x, y, seed) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var u = fade(x - xi), v = fade(y - yi);
    var a = hash2(xi, yi + (seed | 0) * 101);
    var b = hash2(xi + 1, yi + (seed | 0) * 101);
    var c = hash2(xi, yi + 1 + (seed | 0) * 101);
    var d = hash2(xi + 1, yi + 1 + (seed | 0) * 101);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  /* fractal Brownian motion, normalized to ~[0,1] */
  function fbm(x, y, seed, oct) {
    var sum = 0, amp = 1, freq = 1, norm = 0;
    for (var i = 0; i < oct; i++) {
      sum += amp * noise2(x * freq, y * freq, (seed + i * 57) | 0);
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }

  AW.noise = { mulberry32: mulberry32, hash2: hash2, noise2: noise2, fbm: fbm };
})(typeof globalThis !== 'undefined' ? globalThis : window);