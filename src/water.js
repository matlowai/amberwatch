/* Amberwatch - stage 3 lake surface: teal water with real planar reflections.
   install(scene, opts) -> { mesh, material, reflector }
   reflector.update(renderer, scene, camera) renders the scene once into a
   half-resolution target from a mirrored camera; the water shader then
   samples that texture through a ripple-warped screen projection, so the
   castle and bridge genuinely appear in the lake instead of being faked.
   Plus: turquoise body color by depth tint, sun glints, drifting chop.
   Attaches to AW.water. No textures, no network. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  var VERT = [
    'varying vec4 vRefl;',
    'varying vec3 vWorld;',
    'uniform mat4 uTexMatrix;',
    'void main() {',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vWorld = wp.xyz;',
    '  vRefl = uTexMatrix * wp;',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var FRAG = [
    'precision highp float;',
    'varying vec4 vRefl;',
    'varying vec3 vWorld;',
    'uniform sampler2D uRefl;',
    'uniform vec3 uSunDir;',
    'uniform vec3 uSunColor;',
    'uniform vec3 uShallow;',
    'uniform vec3 uDeep;',
    'uniform vec3 uSky;',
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
    '',
    'void main() {',
    '  vec2 p = vWorld.xz;',
    /* ripple field: two crossing travelling trains + fine wind chop */
    '  float r1 = sin(p.x * 4.3 + p.y * 1.6 + uTime * 1.15);',
    '  float r2 = sin(p.x * -2.1 + p.y * 5.2 - uTime * 0.9);',
    '  float chop = vn(p * 5.5 + vec2(uTime * 0.35, -uTime * 0.24)) - 0.5;',
    '  float gx = r1 * 0.30 + r2 * (-0.21) + (vn(p * 5.5 + vec2(0.2, 0.0)) - 0.5) * 1.4;',
    '  float gz = r1 * 0.11 + r2 * 0.62 + (vn(p * 5.5 + vec2(0.0, 0.2)) - 0.5) * 1.4;',
    '  vec3 nrm = normalize(vec3(gx * 0.09, 1.0, gz * 0.09));',
    '',
    '  vec3 vdir = normalize(cameraPosition - vWorld);',
    '  float fres = pow(1.0 - max(dot(nrm, vdir), 0.0), 3.0);',
    '  fres = mix(0.10, 1.0, fres);',
    '',
    /* ripple-warped reflection lookup, clamped to avoid edge smear */
    '  vec2 ruv = vRefl.xy / max(vRefl.w, 0.0001);',
    '  ruv += nrm.xz * 0.030;',
    '  ruv = clamp(ruv, vec2(0.004), vec2(0.996));',
    '  vec3 refl = texture2D(uRefl, ruv).rgb;',
    '  refl *= vec3(0.88, 1.0, 1.03);            /* teal bias in the mirror */',
    '',
    /* body color: turquoise shallows into deeper blue-teal */
    '  float depthT = clamp(vn(p * 0.05) * 0.7 + 0.3, 0.0, 1.0);',
    '  vec3 body = mix(uShallow, uDeep, depthT);',
    /* sun glints riding the crests */
    '  vec3 hv = normalize(uSunDir + vdir);',
    '  float ndh = max(dot(nrm, hv), 0.0);',
    '  float spec = pow(ndh, 260.0);',
    '  float glitter = pow(ndh, 30.0) * 0.16;',
    '',
    '  vec3 col = mix(body, refl, fres);',
    '  col += uSunColor * (spec * 2.2 + glitter);',
    '  col += uSky * 0.05;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function install(scene, opts) {
    opts = opts || {};
    var T = g.THREE;
    var y = opts.y === undefined ? 1.92 : opts.y;
    var wSize = opts.width || 70, dSize = opts.depth || 50;
    var res = opts.resolution || 0.5;

    var rt = new T.WebGLRenderTarget(4, 4, {
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      format: T.RGBAFormat,
      depthBuffer: true
    });

    var material = new T.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      fog: false,
      uniforms: {
        uTexMatrix: { value: new T.Matrix4() },
        uRefl: { value: rt.texture },
        /* clone()/normalize() are not guaranteed on every host Vector3 impl */
        uSunDir: {
          value: (function (s) {
            var l = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z) || 1;
            return new T.Vector3(s.x / l, s.y / l, s.z / l);
          })(opts.sunDir || new T.Vector3(-0.55, 0.30, 0.42))
        },
        uSunColor: { value: new T.Color(0xffd9a0) },
        uShallow: { value: new T.Color(0x33c2ad) },
        uDeep: { value: new T.Color(0x0d6c90) },
        uSky: { value: new T.Color(0x8fd8e6) },
        uTime: { value: 0 }
      }
    });

    var geo = new T.PlaneGeometry(wSize, dSize, 1, 1);
    geo.rotateX(-Math.PI / 2);
    var mesh = new T.Mesh(geo, material);
    mesh.position.set(opts.centerX || 0, y, opts.centerZ || 0);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.renderOrder = 5;
    mesh.name = 'aw-water';
    scene.add(mesh);

    /* --- planar reflector: mirrored camera + bias*proj*view matrix --- */
    var mirror = new T.PerspectiveCamera();
    var vp = new T.Vector3(), vt = new T.Vector3();
    var texMat = material.uniforms.uTexMatrix.value;
    var bias = new T.Matrix4();
    if (bias.set) bias.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0.5, 0.5);
    var size = new T.Vector2();
    var api = { mesh: mesh, material: material, target: rt, passes: 0 };
    /* reflector is its own callable surface: update(renderer, scene, camera) */
    var reflector = {
      update: function (renderer, scene2, camera) {
      material.uniforms.uTime.value += 0.016;
      vp.copy(camera.position);
      camera.getWorldDirection(vt).multiplyScalar(12).add(vp);
      mirror.position.set(vp.x, 2 * y - vp.y, vp.z);
      mirror.up.set(0, -1, 0);
      mirror.lookAt(vt.x, 2 * y - vt.y, vt.z);
      mirror.fov = camera.fov;
      mirror.aspect = camera.aspect;
      mirror.near = camera.near;
      mirror.far = camera.far;
      if (mirror.updateProjectionMatrix) mirror.updateProjectionMatrix();
      if (mirror.updateMatrixWorld) mirror.updateMatrixWorld();
      /* texMatrix = bias * proj * view; skip if the host lacks matrixWorldInverse */
      if (mirror.matrixWorldInverse && texMat.copy && texMat.multiply) {
        texMat.copy(bias).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
      }

      /* stage 4: when the viewer is under the surface (first-person swim) a
         mirrored camera is meaningless - skip the pass and keep the previous
         texture instead of re-rendering the scene. */
      if (camera.position.y < y - 0.02) return false;

      renderer.getDrawingBufferSize(size);
      var rw = Math.max(2, Math.floor(size.x * res));
      var rh = Math.max(2, Math.floor(size.y * res));
      if (rt.width !== rw || rt.height !== rh) rt.setSize(rw, rh);
      var prev = renderer.getRenderTarget();
      mesh.visible = false;
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene2, mirror);
      renderer.setRenderTarget(prev);
      mesh.visible = true;
      api.passes++;
      return true;
      }
    };
    api.reflector = reflector;

    return api;
  }

  AW.water = { install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);