/* Amberwatch - stage 3 sky: turquoise zenith, peach golden-hour horizon,
   analytic sun disc + bloom and layered painterly clouds. One draw call,
   no textures, no network. Attaches to AW.sky.install(scene, opts). */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  var VERT = [
    'varying vec3 vDir;',
    'void main() {',
    '  vDir = normalize(position);',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  gl_Position.z = gl_Position.w;',
    '}'
  ].join('\n');

  /* hash-based value noise so clouds stay painterly without a texture fetch */
  var FRAG = [
    'precision highp float;',
    'varying vec3 vDir;',
    'uniform vec3 uSun;',
    'uniform vec3 uZenith;',
    'uniform vec3 uHigh;',
    'uniform vec3 uHorizon;',
    'uniform vec3 uGlow;',
    'uniform float uTime;',
    '',
    'float h21(vec2 p){',
    '  vec3 q = fract(vec3(p.xyx) * 0.1031);',
    '  q += dot(q, q.yzx + 33.33);',
    '  return fract((q.x + q.y) * q.z);',
    '}',
    'float vn(vec2 p){',
    '  vec2 i = floor(p), f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  float a = h21(i), b = h21(i + vec2(1.0, 0.0));',
    '  float c = h21(i + vec2(0.0, 1.0)), d = h21(i + vec2(1.0, 1.0));',
    '  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
    '}',
    'float fbm(vec2 p){',
    '  float s = 0.0, a = 0.5;',
    '  for (int i = 0; i < 5; i++) { s += a * vn(p); p *= 2.03; a *= 0.5; }',
    '  return s;',
    '}',
    '',
    'void main() {',
    '  vec3 d = normalize(vDir);',
    '  float up = clamp(d.y, -1.0, 1.0);',
    '  float t = pow(clamp(up, 0.0, 1.0), 0.55);',
    /* vertical gradient: peach band hugging the horizon -> turquoise dome */
    '  vec3 col = mix(uHorizon, uHigh, smoothstep(0.0, 0.22, up));',
    '  col = mix(col, uZenith, smoothstep(0.14, 0.85, up));',
    /* warm bloom pooling around the sun near the horizon */
    '  float sd = max(dot(d, normalize(uSun)), 0.0);',
    '  col += uGlow * pow(sd, 7.0) * 0.85;',
    '  col += uGlow * pow(sd, 90.0) * 1.6;',
    /* clouds: two drifting sheets, denser and peach-lit low down */
    '  if (up > -0.02) {',
    '    vec2 sp = d.xz / max(up + 0.16, 0.06);',
    '    float c1 = fbm(sp * 0.55 + vec2(uTime * 0.006, uTime * 0.003));',
    '    float c2 = fbm(sp * 1.35 - vec2(uTime * 0.011, 0.0) + 17.0);',
    '    float cov = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.38);',
    '    float thin = smoothstep(0.30, 0.62, c2) * 0.28;',
    '    float amt = clamp(cov + thin, 0.0, 1.0) * smoothstep(-0.02, 0.10, up);',
    '    float lit = pow(sd, 3.0);',
    '    vec3 shade = mix(vec3(0.90, 0.72, 0.74), vec3(1.0, 0.76, 0.56), lit);',
    '    shade = mix(shade, vec3(1.0, 0.90, 0.80), 0.35 + 0.45 * lit);',
    '    col = mix(col, shade, amt * 0.92);',
    '  }',
    /* sun disc with a soft rim */
    '  float disc = smoothstep(0.9985, 0.99935, sd);',
    '  col += vec3(1.0, 0.94, 0.80) * disc * 6.0;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function install(scene, opts) {
    opts = opts || {};
    var T = g.THREE;
    var src = opts.sunDir || new T.Vector3(-0.55, 0.30, 0.42);
    var sl = Math.sqrt(src.x * src.x + src.y * src.y + src.z * src.z) || 1;
    var sunDir = new T.Vector3(src.x / sl, src.y / sl, src.z / sl);
    var mat = new T.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: T.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        uSun: { value: sunDir },
        uZenith: { value: new T.Color(0x2aa6c8) },
        uHigh: { value: new T.Color(0x74d2da) },
        uHorizon: { value: new T.Color(0xffb27a) },
        uGlow: { value: new T.Color(0xff9a52) },
        uTime: { value: 0 }
      }
    });
    var mesh = new T.Mesh(new T.SphereGeometry(1600, 40, 24), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1000;
    mesh.name = 'aw-sky';
    scene.add(mesh);

    return {
      mesh: mesh,
      material: mat,
      sunDir: sunDir,
      update: function (t) { mat.uniforms.uTime.value = t; }
    };
  }

  AW.sky = { install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);