/* Amberwatch - infinite overworld streaming controller.
    Streams 16x16 chunks around a focus point (the player) with:
      - bounded residency (world._chunkBudget) + explicit unload beyond the
        keep radius (far geometry is dropped; edits survive in the world's
        sparse edit log and are replayed on regeneration)
      - per-frame budget: at most N chunk generations + M mesh rebuilds per
        frame, nearest-first, so streaming never stalls the frame
      - chunk keys "cx,cz" for ANY integer coords incl. negative; the valley
        footprint (keys inside 0..CX-1 / 0..CZ-1) is ALWAYS resident and
        never unloaded, preserving every existing behavior and test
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
    var keepR = opts.keepRadius === undefined ? 6 : opts.keepRadius;  // chunks
    var meshBudget = opts.meshBudget === undefined ? 4 : opts.meshBudget;
    var genBudget = opts.genBudget === undefined ? 3 : opts.genBudget;

    var meshes = new Map();   // "cx,cz" -> THREE.Mesh (or null-ish skipped)
    var want = new Map();     // "cx,cz" -> {cx,cz,d2} desired this frame
    var stats = { loaded: 0, resident: 0, generated: 0, meshes: 0 };

    function key(cx, cz) { return cx + ',' + cz; }
    function parseKey(k) { var p = k.split(','); return { cx: +p[0], cz: +p[1] }; }
    function valleyKey(cx, cz) {
      return (cz >= 0 && cz < CZ && cx >= 0 && cx < CX) ? (cz * CX + cx) : null;
    }

    /* is the chunk mesh resident in the scene? */
    function hasMesh(cx, cz) { return meshes.has(key(cx, cz)); }

    /* build/refresh one chunk mesh; returns true if geometry exists now */
    function buildMesh(cx, cz) {
      var k = key(cx, cz);
      var geo = AW.mesh.build(world, cx, cz, { x0: cx * 16, z0: cz * 16 });
      if (!geo) {
        var old = meshes.get(k);
        if (old) {
          if (scene) scene.remove(old);
          old.geometry.dispose();
          meshes.delete(k);
        }
        return false;
      }
      var mesh = meshes.get(k);
      if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; return true; }
      if (scene && THREE && material) {
        mesh = new THREE.Mesh(geo, material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        scene.add(mesh);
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
          var vk = valleyKey(cx, cz);
          if (vk !== null && hasMesh(cx, cz)) continue;  // valley already resident
          want.set(key(cx, cz), { cx: cx, cz: cz, d2: dx * dx + dz * dz });
        }
      }
      /* unload everything outside the keep window (valley excluded) */
      var r2out = (keepR + 2) * (keepR + 2);
      var toRemove = [];
      meshes.forEach(function (mesh, k) {
        var p = parseKey(k);
        var vk = valleyKey(p.cx, p.cz);
        if (vk !== null) return;                 // never unload the valley
        var ddx = p.cx - ccx, ddz = p.cz - ccz;
        if (ddx * ddx + ddz * ddz > r2out) toRemove.push(p);
      });
      for (var i = 0; i < toRemove.length; i++) unloadOne(toRemove[i].cx, toRemove[i].cz);
      return { ccx: ccx, ccz: ccz };
    }

    /* one streaming tick: nearest-first, budgeted */
    function update(focus) {
      var plan0 = plan(focus.x, focus.z);
      /* 1) mesh rebuilds for dirty chunks inside the window (valley keys
            arrive as numbers; overworld keys as "cx,cz" strings) */
      var dirtyList = [];
      world.dirty.forEach(function (k) {
        if (typeof k === 'number') { dirtyList.push({ valley: k }); return; }
        var p = parseKey(k);
        var vk = valleyKey(p.cx, p.cz);
        if (vk !== null) { dirtyList.push({ valley: vk }); return; }
        if (want.has(key(p.cx, p.cz))) dirtyList.push({ cx: p.cx, cz: p.cz });
      });
      var rebuilt = 0;
      for (var di = 0; di < dirtyList.length && rebuilt < meshBudget; di++) {
        var d = dirtyList[di];
        if (d.valley !== undefined) {
          var vx = d.valley % CX, vz = (d.valley / CX) | 0;
          buildMesh(vx, vz);
        } else {
          buildMesh(d.cx, d.cz);
        }
        rebuilt++;
      }
      /* remove the successfully rebuilt ones from the dirty set */
      for (var dj = 0; dj < Math.min(rebuilt, dirtyList.length); dj++) {
        var dd = dirtyList[dj];
        if (dd.valley !== undefined) world.dirty.delete(dd.valley);
        else world.dirty.delete(key(dd.cx, dd.cz));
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
      /* test/host hook: chunk currently resident near focus? */
      isResident: function (cx, cz) { return hasMesh(cx, cz); }
    };
  }

  AW.stream = { install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);