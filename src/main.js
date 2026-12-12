/* Amberwatch - stage 4 host: THREE scene, FIRST-PERSON player (AW.player),
   chunk mesh manager, and the stage-3 dressing (sky dome, mountain
   silhouettes, reflective lake). Classic script; expects global THREE (r160)
   from ../three.min.js and AW.noise / AW.world / AW.sculpt / AW.mesh /
   AW.sky / AW.mountains / AW.water / AW.axe / AW.player from sibling
   scripts.
   The old orbit camera placed the eye INSIDE the south hill (buried by the
   terrain it was meant to frame), which is why nothing rendered. The camera
   is now the player's eyes: it stands on the verified-air spawn voxel and
   looks straight at the citadel, so the opening frame is the poster view -
   lake, bridge and castle together - and it walks.
   Public API on window.AW.game:
     world, scene, camera, renderer, spawn, landmarks, player, rebuildDirty(),
     frame(dt), undo(), setView(preset), stats(). */
(function (g) {
  'use strict';
  if (typeof document === 'undefined') return; // node: skip DOM side

  var AW = g.AW = g.AW || {};
  var MW = AW.world;

  /* ---- seed selection: ?seed=NN in the URL, else the baked default.
     Every seed gets its own storage namespace so carves never cross-contaminate. */
  var SEED = (function () {
    try {
      var q = (g.location && g.location.search) || '';
      var m = /[?&]seed=(-?\d+)/.exec(q);
      if (m) { var n = parseInt(m[1], 10); if (isFinite(n)) return n | 0; }
    } catch (e) { /* file:// or sandboxed: fall back */ }
    return MW.SEED;
  })();

  var world = new MW.World(SEED);
  var VOX = world.VOX;

  /* ---- golden-hour palette ---- */
  var SKY_HAZE = 0xf0b888;      /* warm peach horizon: the atmospheric-perspective tint */
  var SUN_COLOR = 0xffcf94;
  var sunDir = new THREE.Vector3(-0.64, 0.26, 0.50).normalize();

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
    74, window.innerWidth / Math.max(1, window.innerHeight), 0.05, 900);
  scene.add(camera);   /* so the hand-held axe (a camera child) renders */

  /* Opening framing - stand on the sculpted poster overlook and look at the
     citadel's lower midsection, slightly down: the full castle sits just left
     of centre, its lake and bridge spread below, roofs unclipped and plenty of
     sky above. Set directly here (not only via the player loop) so the very
     first frame - and any headless framing check - already sees the whole
     vista instead of inside a hillside. */
  var OV = world.overlookView;
  (function openingFrame() {
    if (OV) {
      camera.fov = OV.fov * 180 / Math.PI;
      camera.position.set(OV.eye.x, OV.eye.y, OV.eye.z);
      camera.lookAt(new THREE.Vector3(OV.aim.x, OV.aim.y, OV.aim.z));
    } else {
      var sp0 = world.spawn, hl0 = world.headland;
      camera.position.set(sp0.x * VOX, sp0.y * VOX + 1.5, sp0.z * VOX);
      camera.lookAt(new THREE.Vector3(hl0.x * VOX, (world.WL + 34) * VOX, hl0.z * VOX));
    }
    if (camera.updateProjectionMatrix) camera.updateProjectionMatrix();
  })();

  /* ---- lights: warm low sun + cool sky fill + amber bounce ---- */
  var sun = new THREE.DirectionalLight(SUN_COLOR, 2.7);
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

  var chunkMeshes = new Map(); // valley chunk key -> THREE.Mesh

  function chunkKey(cx, cz) { return cz * MW.CX + cx; }

  function rebuildChunk(key) {
    /* numeric keys are valley chunks; the valley grid is baked, not streamed */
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
    /* only service valley keys here; "cx,cz" string keys belong to the streamer */
    var keys = [];
    world.dirty.forEach(function (kk) { if (typeof kk === 'number') keys.push(kk); });
    for (var i = 0; i < keys.length; i++) rebuildChunk(keys[i]);
    if (keys.length === world.dirty.size) {
      world.dirty.clear();
    } else {
      keys.forEach(function (kk) { world.dirty.delete(kk); });
    }
  }

  /* initial full build of the baked valley (keys 0..CX*CZ-1) */
  for (var k = 0; k < MW.CX * MW.CZ; k++) world.dirty.add(k);
  rebuildDirty();

  /* ---- overworld streaming: hand the streamed chunks to AW.stream.
     The host keeps ownership of the valley meshes only; stream.js owns every
     "cx,cz" overworld chunk (any integer coords incl. negative), builds them
     nearest-first under a per-frame budget, and unloads far data (edits live
     on in world._edits and replay on regeneration). ---- */
  var streamer = AW.stream ? AW.stream.install(world, {
    scene: scene,
    material: terrainMat,
    keepRadius: 5,
    genBudget: 3,
    meshBudget: 4,
    /* read the host's already-built valley mesh so the two owners never
       collide; stream builds its own meshes for streamed chunks */
    meshOf: function (valleyKeyNum) { return chunkMeshes.get(valleyKeyNum); },
    canOwn: function () { return null; }
  }) : null;

  /* ---- distant LOD: simplified seed-matched terrain in two cheaper bands
     beyond the full-res/streamed window. Reads world.lodSurfaceY (pure seed,
     no chunk allocation), so far terrain renders without forcing voxel data.
     Bounded per-frame build, reused/disposed geometry, valley never covered.
     Near detail (collision/picking/carving) stays on the full-res chunks. ---- */
  var lod = AW.lod ? AW.lod.install(world, {
    scene: scene,
    keepRadius: 5,
    buildBudget: 4
  }) : null;

  /* ---- first-person player: stands on the spawn voxel, gazes at the
     citadel. The axe swings, carves spheres of cells, Z undoes. ---- */
  var player = AW.player ? AW.player.install(scene, camera, world, {
    dom: renderer.domElement
  }) : null;
  if (player && player.sync) player.sync();

  /* keep the shadow frustum centred on the citadel, tightly fitted */
  var hl = world.headland;
  function fitShadow() {
    sun.target.position.set(hl.x * VOX, (world.WL + 30) * VOX, hl.z * VOX);
    sun.position.copy(sunDir).multiplyScalar(110).add(sun.target.position);
    sun.target.updateMatrixWorld();
    sun.shadow.camera.updateProjectionMatrix();
  }
  fitShadow();

  /* ---- optional performance / position overlay (P) ---- */
  var overlay = null, overlayOn = false;
  function toggleOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'aw-overlay';
      overlay.style.cssText = 'position:fixed;top:10px;left:10px;z-index:9;' +
        'font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#fff6e6;' +
        'background:rgba(30,20,12,0.55);padding:8px 10px;border-radius:6px;' +
        'pointer-events:none;white-space:pre;display:none;' +
        'text-shadow:0 1px 3px rgba(0,0,0,0.5);';
      document.body.appendChild(overlay);
    }
    overlayOn = !overlayOn;
    overlay.style.display = overlayOn ? 'block' : 'none';
  }
  window.addEventListener('keydown', function (e) {
    if (!e.key) return;
    var k = e.key.toLowerCase();
    if (k === 'p') toggleOverlay();
    if (k === 'h') toggleCleanView();
    if (k === 't') travelFrontier();
  });

  /* ---- clean view: H hides the title + controls chrome for a pure vista ---- */
  var chrome = ['aw-title', 'aw-controls'];
  var cleanOn = false;
  function toggleCleanView() {
    cleanOn = !cleanOn;
    for (var i = 0; i < chrome.length; i++) {
      var el = document.getElementById(chrome[i]);
      if (el) el.style.display = cleanOn ? 'none' : '';
    }
  }

  /* hide the big title once the opening view has had a moment to register,
     and dim the controls strip after a while. (CSP blocks inline timers in
     index.html, so both live here in the module script.) */
  setTimeout(function () {
    var t = document.getElementById('aw-title');
    if (t) { t.style.transition = 'opacity 1.6s ease'; t.style.opacity = '0'; }
  }, 6000);
  setTimeout(function () {
    var c = document.getElementById('aw-controls');
    if (c) c.classList.add('dim');
  }, 14000);

  /* ---- main loop: player physics -> dirty remesh -> dressing -> render ---- */
  var t0 = 0, lastMs = null;
  /* absoluteMs marks the rAF/animation-loop path (argument is an ABSOLUTE ms
     timestamp) so we always delta it against the previous mark. A direct
     frame(dt) call from tests passes explicit SECONDS and leaves this false,
     so its small numeric argument (e.g. 0.016) is never misread as ms. This
     is why movement stays frame-rate independent right after reload: real
     rAF timestamps under 1000 (e.g. 250, 480) during the first second are
     still milliseconds, and a naive "< 1000 => seconds" rule made physics run
     ~1000x too fast immediately after load. */
  var absoluteMs = false;
  function frame(dt) {
    var d;
    if (absoluteMs) {
      /* numeric = absolute ms timestamp (any magnitude, incl. < 1000 early);
         non-numeric = caller passed nothing, so sample the wall clock now */
      var nowMs = (typeof dt === 'number') ? dt
        : (typeof performance !== 'undefined' && performance.now)
          ? performance.now() : Date.now();
      d = lastMs !== null ? (nowMs - lastMs) / 1000 : 0.016;  /* ms -> seconds */
      lastMs = nowMs;
    } else {
      d = (typeof dt === 'number') ? dt : 0.016;              /* explicit seconds */
      lastMs = null;   /* don't let a test dt seed the next real-loop delta */
    }
    if (d > 0.1) d = 0.1;           /* clamp after tab-switch stalls */
    if (d < 0) d = 0;
    t0 += d;
    if (player) player.update(d);
    /* stream the overworld around wherever the player actually is, nearest-first
       and budgeted, then remesh whatever valley edits landed this frame */
    var pp = player ? player.controller.pos : world.spawn;
    if (streamer) {
      streamer.update({ x: pp.x / VOX, z: pp.z / VOX });
    }
    /* distant LOD bands follow the player, budgeted + nearest-first */
    if (lod) lod.update({ x: pp.x / VOX, z: pp.z / VOX });
    rebuildDirty();
    if (sky) sky.update(t0);
    if (water && water.reflector) water.reflector.update(renderer, scene, camera);
    if (overlayOn && overlay) {
      var st = player ? player.stats() : {};
      var p = st.pos || { x: 0, y: 0, z: 0 };
      overlay.textContent =
        'amberwatch  ' + Math.round(d * 1000) + 'ms\n' +
        'pos   ' + p.x.toFixed(2) + ', ' + p.y.toFixed(2) + ', ' + p.z.toFixed(2) + ' m\n' +
        'vox   ' + (p.x / VOX).toFixed(0) + ', ' + (p.y / VOX).toFixed(0) + ', ' + (p.z / VOX).toFixed(0) + '\n' +
        'ground ' + st.grounded + '  fly ' + st.flying + '  swim ' + st.inWater + '\n' +
        'swings ' + st.swings + '  debris ' + st.debris + '  chunks ' + chunkMeshes.size + '\n' +
        'lod   full ' + chunkMeshes.size + ' + stream ' + (streamer ? streamer.meshCount() : 0) +
          ' | band1 ' + (lod ? lod.bandCount(0) : 0) + ' (step8)  band2 ' +
          (lod ? lod.bandCount(1) : 0) + ' (step24)\n' +
        'seed  ' + world.seed + '  ' +
        (streamer ? ('stream ' + streamer.meshCount() + ' meshes, ' +
          world.chunkCount() + ' resident, ' + world.editCount() + ' edits')
          : 'stream off');
    }
    renderer.render(scene, camera);
  }
  /* the animation-loop path always receives absolute ms timestamps, however
     small early after reload, so flag it before handing off to the renderer */
  renderer.setAnimationLoop(function (t) { absoluteMs = true; frame(t); });

  /* ---- presets: teleport the player (keeps the same first-person rig) ---- */
  var sp = world.spawn;
  function faceCitadel(fromX, fromZ) {
    return Math.atan2(-(hl.x - fromX), -(hl.z - fromZ));
  }
  var VIEWS = {
    poster: function () {
      if (!player) return;
      player.controller.place(sp.x * VOX, sp.y * VOX, sp.z * VOX, faceCitadel(sp.x, sp.z));
      if (player.sync) player.sync();
    },
    bridge: function () {
      if (!player) return;
      var b = world.bridge;
      player.controller.place(b.x * VOX, (b.y + 1) * VOX, (b.z0 + b.z1) * 0.5 * VOX,
        faceCitadel(b.x, b.z1));
      if (player.sync) player.sync();
    },
    citadel: function () {
      if (!player) return;
      var c = world.citadel;
      player.controller.place((c.gate.x - 6) * VOX, (c.base + 1) * VOX, c.gate.z * VOX,
        faceCitadel(c.gate.x - 6, c.gate.z));
      if (player.sync) player.sync();
    }
  };

  /* ---- travel-to-frontier (T): jump the player out to a far overworld column
     so streaming, picking, collision and editing past every boundary (including
     negative coords) can be exercised directly. Deterministic target so tests
     can assert on it; flight is left off so gravity/feet-rest are really
     tested against streamed terrain. ---- */
  var FRONTIER = { cx: -14, cz: -9 };
  function frontierTarget() {
    var x = FRONTIER.cx * 16 + 8, z = FRONTIER.cz * 16 + 8;
    var h = world.heightAt(x, z);
    return { x: x, z: z, y: h + 1 };
  }
  function travelFrontier() {
    if (!player) return null;
    var t = frontierTarget();
    player.controller.setFly ? player.controller.setFly(true) : (player.controller.flying = true);
    player.controller.place(t.x * VOX, t.y * VOX, t.z * VOX, 0.6);
    player.controller.flying = false;
    player.controller.vel.y = 0;
    if (player.sync) player.sync();
    return t;
  }

  AW.game = {
    world: world, scene: scene, camera: camera, renderer: renderer,
    spawn: world.spawn, player: player,
    landmarks: {
      headland: world.headland, bridge: world.bridge,
      overlook: world.overlook, path: world.path, waterLevel: world.WL,
      citadel: world.citadel
    },
    rebuildDirty: rebuildDirty,
    undo: function () { return player ? player.undo() : world.undo(); },
    frame: frame,
    streamer: streamer,
    lod: lod,
    seed: world.seed,
    frontier: frontierTarget,
    travelFrontier: travelFrontier,
    sky: sky, mountains: mountains, water: waterApi,
    setView: function (name) { if (VIEWS[name]) VIEWS[name](); },
    toggleOverlay: toggleOverlay,
    toggleCleanView: toggleCleanView,
    stats: function () {
      return {
        chunks: chunkMeshes.size,
        streamChunks: streamer ? streamer.meshCount() : 0,
        lodBands: lod ? { band1: lod.bandCount(0), band2: lod.bandCount(1) } : { band1: 0, band2: 0 },
        lodTiles: lod ? lod.tileCount() : 0,
        resident: world.chunkCount(),
        edits: world.editCount(),
        seed: world.seed,
        shadow: sun.shadow.mapSize.width,
        reflections: water && water.reflector ? water.passes : 0
      };
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);