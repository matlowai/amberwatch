/* Amberwatch - host: THREE scene, orbit camera, chunk mesh manager.
   Classic script; expects global THREE (r160) from ../three.min.js and
   AW.noise / AW.world / AW.sculpt (AW.citadel/bridgeWorks/paths/flora) /
   AW.mesh from sibling scripts. Sculptors run inside World._gen, so the
   citadel, five-arch bridge, footpath network and autumn flora are present
   in the voxel data before the first mesh build - all destructible.
   Public API on window.AW.game:
     world, scene, camera, renderer, spawn, landmarks (headland/bridge/
     overlook/path/waterLevel), rebuildDirty(), frame(dt), undo(). */
(function (g) {
  'use strict';
  if (typeof document === 'undefined') return; // node: skip DOM side

  var AW = g.AW = g.AW || {};
  var MW = AW.world;

  var world = new MW.World();
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9fc6e8);
  scene.fog = new THREE.Fog(0x9fc6e8, 30, 140);

  var renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  var camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.05, 400);
  /* start behind the south overlook, looking north across the lake to the headland */
  var sp = world.spawn;
  camera.position.set(sp.x * world.VOX - 4, (sp.y + 6) * world.VOX, (sp.z + 10) * world.VOX);

  var sun = new THREE.DirectionalLight(0xfff2d8, 1.1);
  sun.position.set(-40, 80, 30);
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0xbdd4ee, 0.55));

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
      mesh.matrixAutoUpdate = false;
      scene.add(mesh);
      chunkMeshes.set(key, mesh);
    }
  }

  function rebuildDirty() {
    world.dirty.forEach(rebuildChunk);
    world.dirty.clear();
  }

  /* initial full build */
  for (var k = 0; k < MW.CX * MW.CZ; k++) world.dirty.add(k);
  rebuildDirty();

  /* simple orbit controls (mouse drag rotate, wheel zoom, right-drag pan) */
  var target = new THREE.Vector3(sp.x * world.VOX, sp.y * world.VOX, sp.z * world.VOX);
  var theta = Math.PI, phi = 1.1, dist = 14;
  var dragging = -1, px = 0, py = 0;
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
    dist = Math.max(2, Math.min(80, dist * (1 + Math.sign(e.deltaY) * 0.1)));
    applyCam();
    e.preventDefault();
  }, { passive: false });
  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
  applyCam();

  function frame() {
    rebuildDirty();
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  /* debug carving hook: window.AW.game.carveDemo(x,y,z,r) then undo() */
  AW.game = {
    world: world, scene: scene, camera: camera, renderer: renderer,
    spawn: world.spawn, landmarks: {
      headland: world.headland, bridge: world.bridge,
      overlook: world.overlook, path: world.path, waterLevel: world.WL
    },
    rebuildDirty: rebuildDirty,
    undo: function () { world.undo(); },
    frame: frame
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);