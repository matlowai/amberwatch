/* Amberwatch - stage 4: first-person player controller + terrain interaction.
   Two layers in one classic script:
     AW.player.Controller  - PURE voxel physics (no THREE, no DOM): gravity,
                             feet-rest, WASD relative to yaw, wall slide, auto
                             step-up, grounded jump, swim, creative flight.
                             Fully headless-testable.
     AW.player.install()   - browser layer: binds the Controller to the THREE
                             camera, a hand-held woodcutter's axe, drag-to-look,
                             swing-to-carve (sphere of tiny cells + debris),
                             Z undo, localStorage persistence, F/R keys.
   Attaches to AW.player. Load AFTER world.js, BEFORE main.js. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};
  var MW = AW.world;

  /* ---------------- pure physics controller ---------------- */
  /* positions/velocities are METERS; world.get takes VOXEL coords. */
  function Controller(world, opts) {
    opts = opts || {};
    this.w = world;
    this.VOX = world.VOX;
    this.WL = world.WL;
    this.waterY = (world.WL + 1.0) * this.VOX;   /* water plane height (m) */

    this.radius = opts.radius || 0.15;           /* body half-width (m); a slim
                                                    30cm body fits the 12cm
                                                    voxel scale and rests on
                                                    its own column */
    this.height = opts.height || 1.62;           /* body height (m) */
    this.eye = opts.eye || 1.5;                  /* eye height above feet (m) */

    this.pos = { x: 0, y: 0, z: 0 };             /* feet centre */
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0; this.pitch = 0;                /* radians */

    this.gravity = opts.gravity === undefined ? -24 : opts.gravity;
    this.walkSpeed = opts.walkSpeed || 3.4;
    this.jumpSpeed = opts.jumpSpeed || 6.6;
    this.stepHeight = opts.stepHeight || 0.55;   /* ~4-5 voxel steps */
    this.flySpeed = opts.flySpeed || 9.0;
    this.swimSpeed = opts.swimSpeed || 2.4;
    this.swimUp = opts.swimUp || 3.0;
    this.swimSink = opts.swimSink || -1.4;

    this.grounded = false;
    this.flying = false;
    this.inWater = false;
    this.submerged = false;
  }

  Controller.prototype.place = function (x, y, z, yaw) {
    this.pos.x = x; this.pos.y = y; this.pos.z = z;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.grounded = false; this.flying = false;
    if (yaw !== undefined) this.yaw = yaw;
    this.pitch = 0;
    /* snap onto whatever the column supports so feet never start buried */
    this.settle();
  };

  /* drop (or lift) to rest on the supporting column top */
  Controller.prototype.settle = function () {
    var v = this.VOX;
    var wx = Math.floor(this.pos.x / v), wz = Math.floor(this.pos.z / v);
    var top = this.w.surfaceY(wx, wz);
    if (top < 0) return;
    var restY = (top + 1) * v;
    if (this.pos.y < restY - v) this.pos.y = restY;   /* buried -> lift out */
  };

  /* solid test in world (meter) coords at a box corner set */
  Controller.prototype.solidM = function (mx, my, mz) {
    var v = this.VOX;
    return this.w.get(Math.floor(mx / v), Math.floor(my / v), Math.floor(mz / v)) !== 0;
  };

  /* does the body box (feet at py) at (px,pz) overlap any solid voxel? */
  Controller.prototype.collides = function (px, py, pz) {
    var v = this.VOX, r = this.radius, h = this.height;
    var x0 = Math.floor((px - r) / v), x1 = Math.floor((px + r) / v);
    var z0 = Math.floor((pz - r) / v), z1 = Math.floor((pz + r) / v);
    var y0 = Math.floor((py + 1e-4) / v), y1 = Math.floor((py + h - 1e-4) / v);
    for (var y = y0; y <= y1; y++) {
      for (var z = z0; z <= z1; z++) {
        for (var x = x0; x <= x1; x++) {
          if (this.w.get(x, y, z) !== 0) return true;
        }
      }
    }
    return false;
  };

  /* is this column a water body (lake bed at/below water line)? */
  Controller.prototype.waterAt = function (px, pz) {
    var v = this.VOX, wx = Math.floor(px / v), wz = Math.floor(pz / v);
    var top = this.w.surfaceY(wx, wz);
    return top <= this.WL && this.pos.y < this.waterY;
  };

  Controller.prototype.moveHorizontal = function (dx, dz) {
    if (dx === 0 && dz === 0) return;   /* never step-up on zero input */
    /* full move first */
    if (!this.collides(this.pos.x + dx, this.pos.y, this.pos.z + dz)) {
      this.pos.x += dx; this.pos.z += dz; return;
    }
    /* wall slide: resolve each axis independently */
    if (!this.collides(this.pos.x + dx, this.pos.y, this.pos.z)) this.pos.x += dx;
    if (!this.collides(this.pos.x, this.pos.y, this.pos.z + dz)) this.pos.z += dz;
    /* auto step-up over low ledges when grounded (stairs, path terraces) */
    if (this.grounded || this.inWater) {
      for (var s = 0.12; s <= this.stepHeight + 1e-3; s += 0.12) {
        var ny = this.pos.y + s;
        if (!this.collides(this.pos.x + dx, ny, this.pos.z + dz) &&
          !this.collides(this.pos.x, ny, this.pos.z) &&
          !this.collides(this.pos.x, ny, this.pos.z + dz)) {
          this.pos.y = ny; this.pos.x += dx; this.pos.z += dz;
          return;
        }
      }
    }
  };

  /* move vertically with fine substeps (no tunnelling through 12cm voxels) */
  Controller.prototype.moveVertical = function (dy) {
    var maxStep = this.VOX * 0.5;
    var n = Math.max(1, Math.ceil(Math.abs(dy) / maxStep));
    var inc = dy / n;
    for (var i = 0; i < n; i++) {
      var ny = this.pos.y + inc;
      if (this.collides(this.pos.x, ny, this.pos.z)) {
        if (inc < 0) {
          /* landed: snap feet onto the voxel top just below */
          var v = this.VOX;
          var footY = Math.floor(this.pos.y / v) * v;
          /* back off until clear then rest on boundary */
          this.pos.y = footY;
          if (this.collides(this.pos.x, this.pos.y, this.pos.z)) this.pos.y += v;
          this.grounded = true;
          this.vel.y = 0;
        } else {
          this.vel.y = 0;   /* hit ceiling */
        }
        return;
      }
      this.pos.y = ny;
    }
    this.grounded = false;
  };

  /* input: {fwd,strafe,jump,up,down} in [-1,1]; fwd +1 = forward */
  Controller.prototype.update = function (dt, input) {
    if (dt > 0.05) dt = 0.05;
    input = input || {};

    /* orientation basis on the ground plane (yaw 0 looks toward -Z) */
    var sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    var fx = -sy, fz = -cy;     /* forward */
    var rx = cy, rz = -sy;      /* right */
    var wx = fx * (input.fwd || 0) + rx * (input.strafe || 0);
    var wz = fz * (input.fwd || 0) + rz * (input.strafe || 0);
    var wl = Math.sqrt(wx * wx + wz * wz);
    if (wl > 1) { wx /= wl; wz /= wl; }

    this.inWater = this.waterAt(this.pos.x, this.pos.z);
    var eyeY = this.pos.y + this.eye;
    this.submerged = eyeY < this.waterY;

    if (this.flying) {
      var spd = this.flySpeed;
      this.vel.x = wx * spd; this.vel.z = wz * spd;
      this.vel.y = ((input.up ? 1 : 0) - (input.down ? 1 : 0)) * spd;
      this.grounded = false;
    } else if (this.inWater) {
      var ws = this.swimSpeed;
      this.vel.x = wx * ws; this.vel.z = wz * ws;
      /* buoyant: rise while holding jump, sink gently otherwise; damp */
      var target = (input.jump || input.up) ? this.swimUp : this.swimSink;
      this.vel.y += (target - this.vel.y) * Math.min(1, dt * 6);
      this.grounded = false;
    } else {
      this.vel.x = wx * this.walkSpeed;
      this.vel.z = wz * this.walkSpeed;
      this.vel.y += this.gravity * dt;
      if (input.jump && this.grounded) { this.vel.y = this.jumpSpeed; this.grounded = false; }
      if (this.vel.y < -40) this.vel.y = -40;
    }

    this.moveHorizontal(this.vel.x * dt, this.vel.z * dt);
    this.moveVertical(this.vel.y * dt);

    /* fell out of the world? caller decides respawn; flag it */
    this.outOfWorld = this.pos.y < -2;
  };

  /* forward look vector in world meters (for raycast / gaze) */
  Controller.prototype.lookDir = function () {
    var cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    return { x: -Math.sin(this.yaw) * cp, y: sp, z: -Math.cos(this.yaw) * cp };
  };

  /* eye position in world meters */
  Controller.prototype.eyePos = function () {
    return { x: this.pos.x, y: this.pos.y + this.eye, z: this.pos.z };
  };

  /* ---------------- browser layer ---------------- */
  function install(scene, camera, world, opts) {
    opts = opts || {};
    var T = g.THREE;
    var ctrl = new Controller(world, opts);
    var sp = world.spawn;
    /* face the citadel headland so the opening frame is the poster view:
       yaw 0 looks toward -Z, so yaw = atan2(-(dx), -(dz)) points at (dx,dz) */
    var hl = world.headland;
    var initYaw = Math.atan2(-(hl.x - sp.x), -(hl.z - sp.z));
    /* Open standing on the sculpted poster overlook (clear, high vantage with
       a real ramp down). Fall back to the spawn voxel if no overlook exists. */
    var ov = world.overlookView;
    if (ov && ov.eye) {
      ctrl.place(ov.eye.x, ov.eye.y - world.eyeHeight, ov.eye.z, ov.yaw);
      ctrl.pitch = Math.atan2(ov.aim.y - ov.eye.y,
        Math.hypot(ov.aim.x - ov.eye.x, ov.aim.z - ov.eye.z));
    } else {
      ctrl.place(sp.x * world.VOX, sp.y * world.VOX, sp.z * world.VOX, initYaw);
    }

    var REACH = opts.reach || 5.0;          /* meters */
    var CARVE_R = opts.carveR === undefined ? 2.1 : opts.carveR;  /* voxels */

    /* ---- hand-held axe view model ---- */
    var axe = AW.axe ? AW.axe.build(T) : null;
    if (axe) { camera.add(axe.group); }

    /* swing animation state */
    var swingT = -1;   /* -1 idle; 0..1 progressing */
    var SWING_DUR = 0.34;

    /* ---- input state ---- */
    var keys = {};
    var look = { dragging: false, px: 0, py: 0, down: false, sx: 0, sy: 0, moved: 0 };
    var pendingSwing = false;

    /* a click is only a click if the pointer never travelled past a few px.
       Anything beyond that is a look-drag and must never carve. */
    var CLICK_SLOP = 5;   /* px of cumulative travel that still counts as a click */

    function onKeyDown(e) {
      var k = e.key.toLowerCase();
      /* discrete actions (fly, reset, undo, swing) must ignore the OS key
         repeat that floods keydown while a key is held; a fresh physical
         press has repeat === false (or an undefined repeat, e.g. synthetic). */
      var fresh = !e.repeat;
      keys[k] = true;
      if (fresh) {
        if (k === 'f') { ctrl.flying = !ctrl.flying; ctrl.vel.y = 0; }
        if (k === 'r') { reset(); }
        if (k === 'z') { undoOne(); }
        if (k === 'e') { pendingSwing = true; }
      }
      if (k === ' ' || k === 'spacebar') e.preventDefault();
    }
    function onKeyUp(e) { keys[e.key.toLowerCase()] = false; }

    var el = opts.dom;
    function onMouseDown(e) {
      look.dragging = true; look.down = true;
      look.px = e.clientX; look.py = e.clientY;
      look.sx = e.clientX; look.sy = e.clientY; look.moved = 0;
    }
    function onMouseMove(e) {
      if (!look.dragging) return;
      var dx = e.clientX - look.px, dy = e.clientY - look.py;
      look.px = e.clientX; look.py = e.clientY;
      /* accumulate TOTAL travel from the press point so a long drag that
         happens to end near its start still never counts as a click */
      look.moved += Math.abs(dx) + Math.abs(dy);
      ctrl.yaw -= dx * 0.0032;
      ctrl.pitch = Math.max(-1.5, Math.min(1.5, ctrl.pitch - dy * 0.0032));
    }
    function onMouseUp() { look.dragging = false; }

    /* Decide the swing from the mouseup itself, gated on travel, instead of
       on the browser 'click' event (which also fires after a drag). */
    function onUp(e) {
      look.dragging = false;
      if (!look.down) return;
      look.down = false;
      var travel = Math.abs((e.clientX - look.sx)) + Math.abs((e.clientY - look.sy));
      if (travel <= CLICK_SLOP && look.moved <= CLICK_SLOP) pendingSwing = true;
      look.moved = 0;
    }

    function bindInput(dom) {
      g.addEventListener('keydown', onKeyDown);
      g.addEventListener('keyup', onKeyUp);
      dom.addEventListener('mousedown', onMouseDown);
      g.addEventListener('mousemove', onMouseMove);
      g.addEventListener('mouseup', onUp);
      dom.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    if (opts.dom) bindInput(opts.dom);

    function reset() {
      ctrl.place(sp.x * world.VOX, sp.y * world.VOX, sp.z * world.VOX, initYaw);
    }

    /* ---- carving + persistence ---- */
    var STORE_KEY = 'amberwatch.swings.v1';
    /* One storage namespace per world seed, so ?seed=17 and ?seed=99 never
       share carves. The default seed keeps the original bare key so existing
       saves (and their tests) keep working unchanged. */
    function storeKey() {
      var s = world.seed;
      return (s === MW.SEED) ? STORE_KEY : (STORE_KEY + '.seed' + s);
    }
    function loadLog() {
      try {
        var raw = g.localStorage && g.localStorage.getItem(storeKey());
        return raw ? JSON.parse(raw) : [];
      } catch (e) { return []; }
    }
    function saveLog(log) {
      try { if (g.localStorage) g.localStorage.setItem(storeKey(), JSON.stringify(log)); }
      catch (e) { /* storage full/unavailable: non-fatal */ }
    }

    /* apply one stored swing (voxel sphere) to the world, one undo batch */
    function applySwing(s) {
      world.beginEdit();
      world.carveSphere(s.x, s.y, s.z, s.r);
      return world.endEdit();
    }

    /* restore persisted swings on boot (rebuild voxel state + undo stack) */
    function restore() {
      var log = loadLog();
      for (var i = 0; i < log.length; i++) applySwing(log[i]);
      return log;
    }

    /* raycast from eye along look dir; return first solid hit in voxels */
    function raycastVoxel() {
      var v = world.VOX;
      var e = ctrl.eyePos();
      var d = ctrl.lookDir();
      var step = v * 0.5;
      var last = null;
      for (var t = 0; t <= REACH; t += step) {
        var mx = e.x + d.x * t, my = e.y + d.y * t, mz = e.z + d.z * t;
        var vx = Math.floor(mx / v), vy = Math.floor(my / v), vz = Math.floor(mz / v);
        /* Only the vertical axis is bounded: the overworld is infinite in x/z,
           including negative coords (far chunks load-on-read via world.get).
           Sky and bedrock end the march. */
        if (vy < 0 || vy >= world.H) break;
        if (world.get(vx, vy, vz) !== 0) {
          /* refine to the hit surface */
          return { x: vx, y: vy, z: vz, mat: world.get(vx, vy, vz), hit: true };
        }
        last = { x: vx, y: vy, z: vz };
      }
      return null;
    }

    /* scatter debris: small cubes of the carved material that fly, fall under
       gravity, bounce once on the terrain, damp and settle, then fade + recycle.
       Bounded pool so repeated swings never leak meshes. Works in valley AND
       streamed terrain: collision is resolved against world.get, which
       load-on-reads far chunks, so it never falls through unloaded space. */
    var debris = [];
    var DEBRIS_CAP = 240;          /* hard ceiling on live debris meshes */
    var DEB_G = 9.0;               /* debris gravity (m/s^2) */
    var DEB_BOUNCE = 0.34;         /* vertical restitution on the single bounce */
    var DEB_FRICTION = 0.62;       /* horizontal damping applied at the bounce */
    var FADE_T = 0.6;              /* seconds of fade once settled/expired */

    /* is a debris point inside a solid voxel? world.get covers valley + far */
    function debrisSolid(x, y, z) {
      var v = world.VOX;
      var vy = Math.floor(y / v);
      if (vy < 0) return true;               /* bedrock floor catches debris */
      if (vy >= world.H) return false;
      return world.get(Math.floor(x / v), vy, Math.floor(z / v)) !== 0;
    }

    function recycle(i) {
      var m = debris[i];
      scene.remove(m); m.geometry.dispose(); m.material.dispose();
      debris.splice(i, 1);
    }

    function spawnDebris(hit) {
      if (!T || !scene) return;
      var color = AW.mesh && AW.mesh.debrisColor ? AW.mesh.debrisColor(hit.mat) : 0x8a6a44;
      var n = 14;
      for (var i = 0; i < n; i++) {
        var sz = 0.04 + Math.random() * 0.05;
        var geo = new T.BoxGeometry(sz, sz, sz);
        var mat = new T.MeshLambertMaterial({ color: color, transparent: true, opacity: 1 });
        var m = new T.Mesh(geo, mat);
        m.position.set(hit.x * world.VOX + world.VOX * 0.5, hit.y * world.VOX + world.VOX * 0.5, hit.z * world.VOX + world.VOX * 0.5);
        var sp2 = 1.6 + Math.random() * 2.0;
        m.userData.vel = {
          x: (Math.random() - 0.5) * sp2,
          y: 1.5 + Math.random() * 2.2,
          z: (Math.random() - 0.5) * sp2
        };
        m.userData.half = sz * 0.5;
        m.userData.bounces = 0;          /* only ONE terrain bounce is allowed */
        m.userData.settleT = -1;         /* >=0 once it has come to rest */
        m.userData.life = 1.6 + Math.random() * 0.9;
        m.frustumCulled = false;
        scene.add(m);
        debris.push(m);
      }
      /* cap debris to keep it cheap and bounded (recycle oldest first) */
      while (debris.length > DEBRIS_CAP) recycle(0);
    }

    function updateDebris(dt) {
      var v = world.VOX;
      for (var i = debris.length - 1; i >= 0; i--) {
        var m = debris[i], u = m.userData, vel = u.vel;
        var fading = u.settleT >= 0;

        /* free-fall while airborne: gravity + integrated motion */
        if (!fading) {
          vel.y -= DEB_G * dt;
          var nx = m.position.x + vel.x * dt;
          var ny = m.position.y + vel.y * dt;
          var nz = m.position.z + vel.z * dt;

          if (vel.y < 0 && debrisSolid(nx, ny - u.half, nz)) {
            /* downward move hit solid terrain: bounce once, damp, settle */
            m.position.y = Math.floor(ny - u.half) * v + v + u.half; /* rest on top */
            if (u.bounces < 1) {
              u.bounces++;
              vel.y = -vel.y * DEB_BOUNCE;         /* single rebound */
              vel.x *= DEB_FRICTION; vel.z *= DEB_FRICTION;
              if (vel.y < 0.25) { vel.y = 0; u.settleT = 0; }  /* too slow -> settle */
            } else {
              vel.y = 0; vel.x *= DEB_FRICTION; vel.z *= DEB_FRICTION;
              u.settleT = 0;                        /* bounce spent -> settle */
            }
          } else if (debrisSolid(nx, ny, nz)) {
            /* horizontal block: refuse the blocked x/z move, keep falling */
            m.position.y = ny;
            vel.x *= -0.2; vel.z *= 0.5;
          } else {
            m.position.x = nx; m.position.y = ny; m.position.z = nz;
          }
        }

        /* once settled the cube just fades out; airborne debris also ages out */
        if (fading) {
          u.settleT += dt;
          var o = 1 - u.settleT / FADE_T;
          if (o < 0) o = 0;
          m.material.opacity = o;
          if (u.settleT >= FADE_T) { recycle(i); continue; }
        } else {
          u.life -= dt;
          if (u.life <= 0) { u.settleT = 0; }   /* start fade if still falling */
          else if (u.life < FADE_T) m.material.opacity = Math.max(0, u.life / FADE_T);
        }
      }
      /* hard bound: never hold more than the cap even if spawns raced */
      while (debris.length > DEBRIS_CAP) recycle(0);
    }

    var swingLog = restore();   /* replay persisted edits into the world */

    function doSwing() {
      var hit = raycastVoxel();
      if (!hit) return false;
      var s = { x: hit.x, y: hit.y, z: hit.z, r: CARVE_R };
      applySwing(s);
      swingLog.push(s);
      saveLog(swingLog);
      spawnDebris(hit);
      swingT = 0;
      return true;
    }

    function undoOne() {
      if (!swingLog.length) return 0;
      var n = world.undo();
      swingLog.pop();
      saveLog(swingLog);
      return n;
    }

    /* ---- camera binding each frame ---- */
    function syncCamera() {
      var e = ctrl.eyePos();
      camera.position.set(e.x, e.y, e.z);
      var d = ctrl.lookDir();
      camera.up.set(0, 1, 0);
      /* build orientation by lookAt of eye+dir */
      camera.lookAt(e.x + d.x, e.y + d.y, e.z + d.z);
    }

    function update(dt) {
      var input = {
        fwd: (keys['w'] || keys['arrowup'] ? 1 : 0) - (keys['s'] || keys['arrowdown'] ? 1 : 0),
        strafe: (keys['d'] || keys['arrowright'] ? 1 : 0) - (keys['a'] || keys['arrowleft'] ? 1 : 0),
        jump: !!(keys[' '] || keys['spacebar']),
        up: !!(keys[' '] || keys['spacebar']),
        down: !!keys['shift']
      };
      if (pendingSwing) { doSwing(); pendingSwing = false; }
      ctrl.update(dt, input);

      /* axe swing animation */
      if (swingT >= 0) {
        swingT += dt / SWING_DUR;
        if (swingT > 1) swingT = -1;
      }
      if (axe && axe.animate) axe.animate(swingT < 0 ? 0 : swingT, ctrl, dt);

      syncCamera();
      updateDebris(dt);
    }

    return {
      controller: ctrl,
      axe: axe,
      update: update,
      setKey: function (k, v) { keys[k] = v; },
      reset: reset,
      undo: undoOne,
      swing: doSwing,
      toggleFly: function () { ctrl.flying = !ctrl.flying; },
      stats: function () {
        return {
          grounded: ctrl.grounded, flying: ctrl.flying, inWater: ctrl.inWater,
          submerged: ctrl.submerged, swings: swingLog.length, debris: debris.length,
          pos: ctrl.pos
        };
      },
      /* place the eye at the controller immediately (no frame wait) */
      sync: function () {
        syncCamera();
        if (camera.updateMatrixWorld) camera.updateMatrixWorld(true);
      },
      /* expose for tests / host */
      lookDir: function () { return ctrl.lookDir(); },
      eyePos: function () { return ctrl.eyePos(); }
    };
  }

  AW.player = { Controller: Controller, install: install };
})(typeof globalThis !== 'undefined' ? globalThis : window);