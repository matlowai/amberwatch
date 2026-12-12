/* Amberwatch - infinite overworld streaming controller.
    Streams 16x16 chunks around a focus point (the player) with:
      - bounded residency (world._chunkBudget) + explicit unload beyond the
        keep radius; edits survive eviction because world._edits logs the
        NEW voxel value and replays it on regeneration
      - per-frame budget: at most N chunk generations + M mesh rebuilds per
        frame, nearest-first, so streaming never stalls the frame
      - chunk keys "cx,cz" for ANY integer coords incl. negative
      - the valley footprint (keys inside 0..CX-1 / 0..CZ-1) is meshed by the
        host once and is never unloaded, preserving every existing behavior

    Integration contract: the host supplies meshOf/canOwn so that ANY
    streaming module can take over mesh ownership. When the host can hand over
    (main.js does), stream.js owns the meshes exclusively and the host's
    rebuildDirty must not double-build.

    Attaches to global AW.stream; load AFTER world/mesh, BEFORE main. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  function install(world, opts) {
    opts = opts || {};
    var CX = world.CX, CZ = world.CZ;
    var THREE = g.THREE;
    var scene = opts.scene || null;
    var material = opts.material || null;
    var keepR = opts.keepRadius === undefined ? 6 : opts.keepRadius;
    var meshBudget = opts.meshBudget === undefined ? 4 : opts.meshBudget;
    var genBudget = opts.genBudget === undefined ? 3 : opts.genBudget;

    /* host-owned mesh lookup (main.js's chunkMeshes map, valley keys = numbers) */
    var meshOf = opts.meshOf || null;
    /* host hands over a mesh it already built, so stream can reuse/dispose it */
    var canOwn = opts.canOwn || null;

    var meshes = new Map();   // "cx,cz" -> THREE.Mesh (or headless stand-in)
    var want = new Map();     // "cx,cz" -> {cx,cz,d2} desired this frame
    var stats = { loaded: 0, resident: 0, generated: 0, meshes: 0 };

    function key(cx, cz) { return cx + ',' + cz; }
    function parseKey(k) { var p = k.split(','); return { cx: +p[0], cz: +p[1] }; }
    function valleyKey(cx, cz) {
      return (cz >= 0 && cz < CZ && cx >= 0 && cx < CX) ? (cz * CX + cx) : null;
    }

    function hasMesh(cx, cz) { return meshes.has(key(cx, cz)); }

    /* is the chunk already visible in the scene (host-owned valley mesh)? */
    function hostMesh(cx, cz) {
      if (!meshOf) return null;
      var vk = valleyKey(cx, cz);
      if (vk === null) return null;
      var m = meshOf(vk);
      return (m && m.geometry) ? m : null;
    }

    /* build/refresh one chunk mesh; returns true if geometry exists now */
    function buildMesh(cx, cz) {
      var k = key(cx, cz);
      var geo = AW.mesh.build(world, cx, cz, { x0: cx * 16, z0: cz * 16 });
      if (!geo) {
        var gone = meshes.get(k);
        if (gone) {
          if (scene && gone.geometry) scene.remove(gone);
          if (gone.geometry && gone.geometry.dispose) gone.geometry.dispose();
          meshes.delete(k);
        }
        return false;
      }
      var mesh = meshes.get(k);
      if (mesh && mesh.geometry) { mesh.geometry.dispose(); mesh.geometry = geo; return true; }
      if (scene && THREE && material) {
        /* reuse a mesh the host already put in the scene, when it allows it */
        var inherited = canOwn ? canOwn(cx, cz) : null;
        if (inherited && inherited.geometry) {
          inherited.geometry.dispose();
          inherited.geometry = geo;
          mesh = inherited;
        } else {
          mesh = new THREE.Mesh(geo, material);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.matrixAutoUpdate = false;
          scene.add(mesh);
        }
        meshes.set(k, mesh);
      } else {
        meshes.set(k, { geometry: geo });   /* headless stand-in */
      }
      return true;
    }

    /* drop a far chunk's mesh + data (edits persist in world._edits) */
    function unloadOne(cx, cz) {
      var k = key(cx, cz);
      var mesh = meshes.get(k);
      if (mesh) {
        if (scene && mesh.geometry) scene.remove(mesh);
        if (mesh.geometry && mesh.geometry.dispose) mesh.geometry.dispose();
        meshes.delete(k);
      }
      if (world._chunks && world._chunks.has(k)) {
        world._chunks.delete(k);
        var li = world._lru.indexOf(k);
        if (li >= 0) world._lru.splice(li, 1);
      }
    }

    /* recompute the desired chunk window around focus (voxel coords) */
    function plan(fx, fz) {
      want.clear();
      var ccx = Math.floor(fx / 16), ccz = Math.floor(fz / 16);
      for (var dz = -keepR; dz <= keepR; dz++) {
        for (var dx = -keepR; dx <= keepR; dx++) {
          var cx = ccx + dx, cz = ccz + dz;
          /* valley chunks are meshed by the host exactly once: skip them */
          if (valleyKey(cx, cz) !== null) continue;
          want.set(key(cx, cz), { cx: cx, cz: cz, d2: dx * dx + dz * dz });
        }
      }
      /* unload everything outside the keep window */
      var r2out = (keepR + 2) * (keepR + 2);
      var toRemove = [];
      meshes.forEach(function (mesh, k) {
        var p = parseKey(k);
        var ddx = p.cx - ccx, ddz = p.cz - ccz;
        if (ddx * ddx + ddz * ddz > r2out) toRemove.push(p);
      });
      for (var i = 0; i < toRemove.length; i++) unloadOne(toRemove[i].cx, toRemove[i].cz);
      return { ccx: ccx, ccz: ccz };
    }

    /* one streaming tick: nearest-first, budgeted */
    function update(focus) {
      var plan0 = plan(focus.x, focus.z);
      /* 1) mesh rebuilds for dirty chunks inside the window. Valley dirty keys
            (numbers) are the host's business and are left for it to service. */
      var dirtyList = [];
      world.dirty.forEach(function (k) {
        if (typeof k === 'number') return;            // host-owned valley key
        var p = parseKey(k);
        if (want.has(key(p.cx, p.cz))) dirtyList.push({ cx: p.cx, cz: p.cz });
      });
      var rebuilt = 0;
      for (var di = 0; di < dirtyList.length && rebuilt < meshBudget; di++) {
        buildMesh(dirtyList[di].cx, dirtyList[di].cz);
        rebuilt++;
      }
      for (var dj = 0; dj < Math.min(rebuilt, dirtyList.length); dj++) {
        world.dirty.delete(key(dirtyList[dj].cx, dirtyList[dj].cz));
      }
      /* 2) generate + mesh missing chunks, nearest first, budgeted */
      var list = [];
      want.forEach(function (w) { if (!hasMesh(w.cx, w.cz)) list.push(w); });
      list.sort(function (a, b) { return a.d2 - b.d2; });
      var gen = 0;
      for (var li = 0; li < list.length && gen < genBudget; li++) {
        world.getChunk(list[li].cx, list[li].cz);
        buildMesh(list[li].cx, list[li].cz);
        gen++;
      }
      stats.loaded += gen;
      stats.generated = list.length;
      stats.resident = world._chunks ? world._chunks.size : 0;
      stats.meshes = meshes.size;
      return { center: plan0, pending: list.length };
    }

    /* drain everything (used by tests / initial build) */
    function updateAll(focus, maxIters) {
      var it = 0, res;
      do {
        res = update(focus);
        it++;
      } while (res.pending > 0 && it < (maxIters || 10000));
      return res;
    }

    return {
      update: update,
      updateAll: updateAll,
      buildMesh: buildMesh,
      hasMesh: hasMesh,
      stats: stats,
      meshCount: function () { return meshes.size; },
      /* host hook: chunk currently resident near focus? */
      isResident: function (cx, cz) { return hasMesh(cx, cz); }
    };
  }

  AW.stream = { install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);