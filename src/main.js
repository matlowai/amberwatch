/* Amberwatch - host: THREE scene, orbit camera, chunk mesh manager, and the
   stage-3 golden-hour dressing (sky dome, mountain silhouettes, reflective
   lake). Classic script; expects global THREE (r160) from ../three.min.js and
   AW.noise / AW.world / AW.sculpt / AW.mesh / AW.sky / AW.mountains / AW.water
   from sibling scripts. Sculptors run inside World._gen, so the citadel,
   bridge, paths and flora are in the voxel data before the first mesh build.
   Opening camera: just off the south overlook, LOOKING AT the citadel so its
   roofs, the lake and the bridge fill the frame together.
   Public API on window.AW.game:
     world, scene, camera, renderer, spawn, landmarks, rebuildDirty(),
     frame(dt), undo(), setView(preset), stats(). */
(function (g) {
  'use strict';
  if (typeof document === 'undefined') return; // node: skip DOM side

  var AW = g.AW = g.AW || {};
  var MW = AW.world;

  var world = new MW.World();
  var VOX = world.VOX;

  /* ---- golden-hour palette ---- */
  var SKY_HAZE = 0xe9c39a;      /* peach horizon: the atmospheric-perspective tint */
  var SUN_COLOR = 0xffd9a4;
  var sunDir = new THREE.Vector3(-0.62, 0.34, 0.52).normalize();

  var scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY_HAZE);
  scene.fog = new THREE.Fog(SKY_HAZE, 46, 260);

  var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.appendChild(renderer.domElement);

  var camera = new THREE.PerspectiveCamera(
    52, window.innerWidth / Math.max(1, window.innerHeight), 0.05, 900);

  /* ---- lights: warm low sun + cool sky fill + amber bounce ---- */
  var sun = new THREE.DirectionalLight(SUN_COLOR, 2.5);
  var sunOffset = sunDir.clone().multiplyScalar(70);
  sun.position.copy(sunOffset);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 260;
  var SC = 46;                       /* shadow box half-extent, meters */
  sun.shadow.camera.left = -SC; sun.shadow.camera.right = SC;
  sun.shadow.camera.top = SC; sun.shadow.camera.bottom = -SC;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);

  scene.add(new THREE.HemisphereLight(0x9fd8ea, 0xc08a52, 0.85));
  var bounce = new THREE.DirectionalLight(0xffc98a, 0.35);
  bounce.position.set(0.5, -0.3, -0.6);
  scene.add(bounce);

  /* ---- stage-3 dressing ---- */
  var sky = AW.sky ? AW.sky.install(scene, { sunDir: sunDir }) : null;
  var mtnCenter = new THREE.Vector3(world.W * VOX * 0.5, 0, world.D * VOX * 0.5);
  var mountains = AW.mountains ? AW.mountains.build(mtnCenter, { seed: 913377 }) : null;
  if (mountains) { mountains.visible = true; scene.add(mountains); }

  var waterApi = AW.water ? AW.water.install(scene, {
    y: (world.WL + 1.0) * VOX,
    width: world.W * VOX + 12,
    depth: world.D * VOX + 12,
    centerX: mtnCenter.x, centerZ: mtnCenter.z,
    sunDir: sunDir,
    resolution: 0.5
  }) : null;
  var water = waterApi && waterApi.reflector ? waterApi : null;
  if (waterApi && !water) {
    console.error('AW.water: install() returned no reflector');
  }

  var terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  var chunkMeshes = new Map(); // chunk key -> THREE.Mesh

  function chunkKey(cx, cz) { return cz * MW.CX + cx; }

  function rebuildChunk(key) {
    var cx = key % MW.CX, cz = (key / MW.CX) | 0;
    var geo = AW.mesh.build(world, cx, cz);
    var mesh = chunkMeshes.get(key);
    if (!geo) {
      if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); chunkMeshes.delete(key); }
      return;
    }
    if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; }   // mesh reuse
    else {
      mesh = new THREE.Mesh(geo, terrainMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      scene.add(mesh);
      chunkMeshes.set(key, mesh);
    }
  }

  function rebuildDirty() {
    if (world.dirty.size === 0) return;
    world.dirty.forEach(rebuildChunk);
    world.dirty.clear();
  }

  /* initial full build */
  for (var k = 0; k < MW.CX * MW.CZ; k++) world.dirty.add(k);
  rebuildDirty();

  /* ---- camera framing: poster composition from near the overlook ----
     The orbit `target` IS the eye point the player stands at (just above and
     behind the overlook); theta/phi place the camera BACK along the sight
     line toward the citadel, so the opening frame is the overlook view and
     the gaze is guaranteed to hit the castle. */
  var hl = world.headland;
  var sp = world.spawn;
  var eyeVox = { x: sp.x - 1.5, y: sp.y + 4, z: sp.z + 2.5 };
  var target = new THREE.Vector3(eyeVox.x * VOX, eyeVox.y * VOX, eyeVox.z * VOX);
  var aim = new THREE.Vector3(hl.x * VOX, (world.WL + 46) * VOX, hl.z * VOX);
  var theta = Math.PI * 0.86, phi = 1.14, dist = 30;
  var dragging = -1, px = 0, py = 0;

  /* orbit angles that put the camera `dist` metres behind the eye point,
     looking straight at the citadel spires */
  function overlookFrame() {
    /* stand ON the overlook summit, a metre back from the spawn marker and a
       few voxels above it, so the frame is unmistakably the overlook view */
    target.set((sp.x - 1.0) * VOX, (sp.y + 3.0) * VOX, (sp.z + 1.0) * VOX);
    var dx = aim.x - target.x, dy = aim.y - target.y, dz = aim.z - target.z;
    var L = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    var hl2 = Math.sqrt(dx * dx + dz * dz);
    /* poster eye: close enough that the citadel reads large, far enough that
       the whole lake span and the bridge stay inside the frame */
    dist = Math.max(4, Math.min(0.30 * hl2, 14));
    theta = Math.atan2(dx, dz) + Math.PI;
    phi = Math.acos(Math.max(-1, Math.min(1, -dy / L)));
    phi = Math.max(0.1, Math.min(1.5, phi));
    applyCam();
    camera.lookAt(aim);
  }
  overlookFrame();

  function applyCam() {
    camera.position.set(
      target.x + dist * Math.sin(phi) * Math.sin(theta),
      target.y + dist * Math.cos(phi),
      target.z + dist * Math.sin(phi) * Math.cos(theta));
    camera.lookAt(target);
  }

  var el = renderer.domElement;
  el.addEventListener('mousedown', function (e) { dragging = e.button; px = e.clientX; py = e.clientY; });
  window.addEventListener('mouseup', function () { dragging = -1; });
  window.addEventListener('mousemove', function (e) {
    if (dragging < 0) return;
    var dx = e.clientX - px, dy = e.clientY - py; px = e.clientX; py = e.clientY;
    if (dragging === 0) { theta -= dx * 0.005; phi = Math.max(0.1, Math.min(1.55, phi - dy * 0.005)); }
    else {
      var f = dist * 0.0016;
      var fx = Math.sin(theta), fz = Math.cos(theta);
      target.x -= (fz * dx) * f * -1; target.z += (fx * dx) * f * -1;
    }
    applyCam();
  });
  el.addEventListener('wheel', function (e) {
    dist = Math.max(2, Math.min(90, dist * (1 + Math.sign(e.deltaY) * 0.1)));
    applyCam();
    e.preventDefault();
  }, { passive: false });
  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
  applyCam();

  /* keep the shadow frustum centred on the citadel and tightly fitted, so the
     2048 map covers the skyline crisply instead of smearing over the valley */
  function fitShadow() {
    sun.target.position.set(hl.x * VOX, (world.WL + 30) * VOX, hl.z * VOX);
    sun.position.copy(sunDir).multiplyScalar(110)
      .add(sun.target.position);
    sun.target.updateMatrixWorld();
    sun.shadow.camera.updateProjectionMatrix();
  }
  fitShadow();

  var t0 = 0;
  function frame(dt) {
    var d = (dt === undefined) ? 0.016 : dt;
    t0 += d;
    rebuildDirty();
    if (sky) sky.update(t0);
    if (water && water.reflector) water.reflector.update(renderer, scene, camera);
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  var VIEWS = {
    poster: overlookFrame,
    bridge: function () {
      target.set(world.bridge.x * VOX, (world.WL + 12) * VOX,
        (world.bridge.z0 + world.bridge.z1) * 0.5 * VOX);
      theta = Math.PI * 0.62; phi = 1.18; dist = 22; applyCam();
    },
    citadel: function () {
      target.set(hl.x * VOX, (world.WL + 52) * VOX, hl.z * VOX);
      theta = Math.PI * 0.92; phi = 1.02; dist = 18; applyCam();
    }
  };

  AW.game = {
    world: world, scene: scene, camera: camera, renderer: renderer,
    spawn: world.spawn,
    landmarks: {
      headland: world.headland, bridge: world.bridge,
      overlook: world.overlook, path: world.path, waterLevel: world.WL,
      citadel: world.citadel
    },
    rebuildDirty: rebuildDirty,
    undo: function () { world.undo(); },
    frame: frame,
    sky: sky, mountains: mountains, water: waterApi,
    setView: function (name) { if (VIEWS[name]) VIEWS[name](); },
    stats: function () {
      return {
        chunks: chunkMeshes.size,
        shadow: sun.shadow.mapSize.width,
        reflections: water && water.reflector ? water.passes : 0
      };
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);