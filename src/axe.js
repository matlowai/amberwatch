/* Amberwatch - stage 4: hand-held woodcutter's axe view model.
   A chunky felling axe: curved ash handle, forged steel head with a bright
   honed cutting edge and a poll, warm amber-wood grip wrap. Low-poly, no
   textures. Built in camera-local space (camera looks down -Z), so it rides
   in the lower-right of the view like a first-person tool.
   AW.axe.build(THREE) -> { group, animate(swingT, ctrl, dt), swingT }.
   Attaches to AW.axe. Load BEFORE player.js and main.js. */
(function (g) {
  'use strict';
  var AW = g.AW = g.AW || {};

  var WOOD = 0x8a5a2b, WOOD_DARK = 0x5f3d1c;
  var STEEL = 0xc9d2da, STEEL_EDGE = 0xeef4f8, STEEL_DARK = 0x7d8792;
  var WRAP = 0xb07a3a;

  /* shared axe geometries (built once per host THREE) */
  var shared = null;
  function geos(T) {
    if (!shared) {
      shared = {
        shaft: new T.CylinderGeometry(0.026, 0.032, 0.72, 10),
        grip: new T.CylinderGeometry(0.034, 0.036, 0.20, 10),
        head: new T.BoxGeometry(0.10, 0.11, 0.14),
        cheek: new T.BoxGeometry(0.075, 0.085, 0.06),
        bit: new T.BoxGeometry(0.028, 0.16, 0.05),
        edge: new T.BoxGeometry(0.012, 0.17, 0.028),
        flare: new T.BoxGeometry(0.03, 0.12, 0.03),
        poll: new T.BoxGeometry(0.06, 0.09, 0.06),
        pom: new T.BoxGeometry(0.05, 0.03, 0.05)
      };
    }
    return shared;
  }

  function box(T, w, h, d, color, x, y, z) {
    var geo = new T.BoxGeometry(w, h, d);
    var mat = new T.MeshLambertMaterial({ color: color });
    var m = new T.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.frustumCulled = false;
    return m;
  }

  function build(T) {
    var group = new T.Group();
    group.name = 'aw-axe';

    /* the whole axe hangs off this pivot so we can swing it as a unit */
    var pivot = new T.Group();
    pivot.position.set(0.34, -0.34, -0.62);   /* camera-local: lower-right, in front */
    group.add(pivot);

    var axe = new T.Group();
    pivot.add(axe);
    /* half-size tool so it stays a modest corner accent, lower-RIGHT */
    if (axe.scale && axe.scale.set) axe.scale.set(0.5, 0.5, 0.5);
    /* orient the axe diagonally across the view, head up-left */
    axe.rotation.set(0.15, 0.25, 0.5);
    var G = geos(T);

    /* --- handle: long tapered ash shaft --- */
    var handle = new T.Mesh(G.shaft, new T.MeshLambertMaterial({ color: WOOD }));
    handle.frustumCulled = false;
    axe.add(handle);
    /* subtle shaft taper highlight */
    var grip = new T.Mesh(G.grip, new T.MeshLambertMaterial({ color: WRAP }));
    grip.position.set(0, -0.26, 0);
    grip.frustumCulled = false;
    axe.add(grip);

    /* --- head at the top of the shaft --- */
    var headY = 0.34;
    /* forged body block */
    var head = new T.Mesh(G.head, new T.MeshLambertMaterial({ color: STEEL_DARK }));
    head.position.set(0, headY, 0);
    head.frustumCulled = false;
    axe.add(head);
    /* cheek / eye taper toward the bit */
    var cheek = new T.Mesh(G.cheek, new T.MeshLambertMaterial({ color: STEEL }));
    cheek.position.set(0, headY + 0.01, 0.10);
    cheek.frustumCulled = false;
    axe.add(cheek);

    /* cutting bit: a thin bright wedge that flares to the honed edge */
    var bit = new T.Mesh(G.bit, new T.MeshLambertMaterial({ color: STEEL }));
    bit.position.set(-0.02, headY, 0.16);
    bit.frustumCulled = false;
    axe.add(bit);
    /* honed cutting edge: a sliver of bright steel catching the light */
    var edge = new T.Mesh(G.edge, new T.MeshLambertMaterial({ color: STEEL_EDGE }));
    edge.position.set(-0.045, headY, 0.185);
    edge.frustumCulled = false;
    axe.add(edge);
    /* bit flare (axe heads widen toward the edge) */
    var flare = new T.Mesh(G.flare, new T.MeshLambertMaterial({ color: STEEL }));
    flare.position.set(-0.028, headY, 0.15);
    flare.frustumCulled = false;
    axe.add(flare);

    /* poll (hammer-ish back of the head) */
    var poll = new T.Mesh(G.poll, new T.MeshLambertMaterial({ color: STEEL_DARK }));
    poll.position.set(0, headY, -0.10);
    poll.frustumCulled = false;
    axe.add(poll);
    /* small amber pommel accent where hand meets shaft */
    var pom = new T.Mesh(G.pom, new T.MeshLambertMaterial({ color: 0xd9a441 }));
    pom.position.set(0, -0.37, 0);
    pom.frustumCulled = false;
    axe.add(pom);

    /* soft self-illumination so the tool reads in the golden-hour scene */
    var glow = new T.PointLight(0xffd9a4, 0.35, 2.2, 2);
    glow.position.set(-0.1, 0.3, 0.2);
    axe.add(glow);

    /* ---- idle sway + swing animation ---- */
    var basePos = pivot.position.clone ? pivot.position.clone() : { x: 0.34, y: -0.34, z: -0.62 };
    var bobT = 0;

    /* rest + swing keyframes on the pivot (position + rotation) */
    function animate(swingT, ctrl, dt) {
      bobT += dt || 0.016;
      var idleBob = Math.sin(bobT * 1.8) * 0.006;
      var sway = 0;
      if (ctrl && ctrl.vel) {
        var sp = Math.hypot(ctrl.vel.x, ctrl.vel.z);
        sway = Math.sin(bobT * 9.0) * 0.02 * Math.min(1, sp / 3.0);
      }

      var px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0;
      if (swingT > 0) {
        /* ease a wind-up -> strike -> recover arc */
        var t = swingT;
        /* wind up back/up then chop down-forward */
        var wind = Math.min(1, t / 0.35);
        var chop = Math.max(0, Math.min(1, (t - 0.35) / 0.4));
        var rec = Math.max(0, (t - 0.75) / 0.25);
        /* wind-up raises the head back */
        ry = -0.5 * wind + 1.3 * chop - 0.8 * rec;
        rx = 0.7 * wind - 1.6 * chop + 0.9 * rec;
        pz = 0.12 * wind - 0.18 * chop + 0.06 * rec;
        py = 0.10 * wind - 0.10 * chop;
      }

      pivot.position.x = basePos.x + px + sway;
      pivot.position.y = basePos.y + py + idleBob;
      pivot.position.z = basePos.z + pz;
      pivot.rotation.set(rx, ry, rz);
    }

    return { group: group, pivot: pivot, axe: axe, animate: animate };
  }

  AW.axe = { build: build };
})(typeof globalThis !== 'undefined' ? globalThis : window);