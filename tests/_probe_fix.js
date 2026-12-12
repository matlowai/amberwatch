'use strict';
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'src', f));

/* ---- THREE stub (movement.test pattern) ---- */
class V3 { constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} copy(v){this.x=v.x;this.y=v.y;this.z=v.z;return this;} clone(){return new V3(this.x,this.y,this.z);} add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;} addScaledVector(v,s){this.x+=v.x*s;this.y+=v.y*s;this.z+=v.z*s;return this;} multiplyScalar(s){this.x*=s;this.y*=s;this.z*=s;return this;} length(){return Math.hypot(this.x,this.y,this.z);} normalize(){const l=this.length()||1;return this.multiplyScalar(1/l);} sub(v){return new V3(this.x-v.x,this.y-v.y,this.z-v.z);} }
class V2 { constructor(x=0,y=0){this.x=x;this.y=y;} set(x,y){this.x=x;this.y=y;return this;} }
class Color { constructor(h){this.hex=h;} }
class M4 { set(){return this;} multiply(o){return this;} copy(){return this;} identity(){return this;} }
class Obj3D { constructor(){this.children=[];this.position=new V3();this.rotation={x:0,y:0,z:0,set(a,b,c){this.x=a;this.y=b;this.z=c;}};this.scale=new V3(1,1,1);this.up=new V3(0,1,0);this.visible=true;this.renderOrder=0;} add(o){this.children.push(o);return this;} remove(o){const i=this.children.indexOf(o);if(i>=0)this.children.splice(i,1);} updateMatrix(){} updateMatrixWorld(){} getWorldDirection(t){return (t||new V3()).set(0,0,-1);} lookAt(){} traverse(fn){fn(this);for(const c of this.children)c.traverse?c.traverse(fn):fn(c);} }
class Geo { constructor(){this.attributes={};} setAttribute(n,a){this.attributes[n]=a;} setIndex(){} computeVertexNormals(){} computeBoundingSphere(){this.boundingSphere={radius:1};} rotateX(){return this;} dispose(){} }
class Attr { constructor(a,s){this.array=a;this.itemSize=s;this.count=a.length/s;} }
class Mesh extends Obj3D { constructor(g,m){super();this.geometry=g;this.material=m;this.isMesh=true;this.userData={};} }
class Group extends Obj3D {}
class Cam extends Obj3D { constructor(f=50){super();this.fov=f;this.aspect=1;this.near=0.1;this.far=1000;} updateProjectionMatrix(){} updateMatrixWorld(){} }
class Light extends Obj3D { constructor(c,i){super();this.color=c;this.intensity=i;this.target=new Obj3D();} }
class Mat { constructor(o){Object.assign(this,o||{});if(this.opacity===undefined)this.opacity=1;} dispose(){} }

let storedLoop = null;
globalThis.THREE = {
  Vector2:V2, Vector3:V3, Color, Matrix4:M4, Object3D:Obj3D, Group,
  BufferGeometry:Geo, BufferAttribute:Attr, Mesh, Scene:Obj3D,
  PerspectiveCamera:Cam, OrthographicCamera:Cam,
  ShaderMaterial:Mat, MeshLambertMaterial:Mat, MeshBasicMaterial:Mat,
  PlaneGeometry:Geo, SphereGeometry:Geo, BoxGeometry:Geo, CylinderGeometry:Geo,
  WebGLRenderer: class {
    constructor(){this.shadowMap={enabled:false,type:0};this.renderCount=0;this.domElement={addEventListener(t,f){(domL[t]=domL[t]||[]).push(f);},style:{}};}
    setPixelRatio(){} setSize(){} setAnimationLoop(fn){storedLoop=fn;}
    getRenderTarget(){return null;} setRenderTarget(){} clear(){} render(){this.renderCount++;}
    getDrawingBufferSize(t){return (t||new V3()).set(1920,1080);}
  },
  DirectionalLight: class extends Light { constructor(c,i){super(c,i);this.castShadow=false;this.shadow={mapSize:{set(){}},camera:{updateProjectionMatrix(){}},bias:0,normalBias:0};} },
  HemisphereLight: class extends Light {}, PointLight: class extends Light {},
  WebGLRenderTarget: class { constructor(w,h){this.width=w;this.height=h;this.texture={name:'rt'};} setSize(){} },
  SRGBColorSpace:'srgb', ACESFilmicToneMapping:4, PCFSoftShadowMap:2, LinearFilter:1, RGBAFormat:1023, UnsignedByteType:1009,
  BackSide:1, FrontSide:0, Fog: class { constructor(c,n,f){this.color=c;this.near=n;this.far=f;} }
};

/* ---- capture window + dom listeners ---- */
const winL = {}, domL = {};
globalThis.window = globalThis;
globalThis.window.innerWidth=1920; globalThis.window.innerHeight=1080; globalThis.window.devicePixelRatio=1;
globalThis.addEventListener = (t,fn)=>{ (winL[t]=winL[t]||[]).push(fn); };
globalThis.document = { body:{appendChild(){}}, createElement:()=>({style:{},appendChild(){}}) };
const store = {};
globalThis.localStorage = { getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{store[k]=String(v);}, removeItem:k=>{delete store[k];} };
function fireWin(t,ev){ (winL[t]||[]).forEach(f=>f(ev)); }
function fireDom(t,ev){ (domL[t]||[]).forEach(f=>f(ev)); }

load('noise.js'); load('world.js'); load('sculpt.js'); load('mesh.js');
load('sky.js'); load('mountains.js'); load('water.js'); load('axe.js'); load('player.js'); load('main.js');

const G = globalThis.AW, game = G.game, player = game.player, ctrl = player.controller, world = game.world, V = world.VOX;
const results = [];
function ok(c,m){ results.push([!!c,m]); }

/* ===== 1. keydown repeat ignored for discrete 'f' ===== */
let fly0 = ctrl.flying;
fireWin('keydown', { key:'f', repeat:false, preventDefault(){} });
let flyA = ctrl.flying;
fireWin('keydown', { key:'f', repeat:true, preventDefault(){} });
fireWin('keydown', { key:'f', repeat:true, preventDefault(){} });
let flyB = ctrl.flying;
ok(flyA !== fly0, 'fresh F toggles fly');
ok(flyB === flyA, 'repeated keydown (repeat:true) ignored for F');
fireWin('keyup', { key:'f' });
/* also 'e' repeat must not queue multiple swings */

/* ===== 2. frame-rate independence with early sub-1000 rAF stamps ===== */
ok(!!storedLoop, 'host installed the animation loop');
ctrl.place(120, 60, 120, 0);          /* airborne-ish spot; reset vel */
ctrl.vel.x=0; ctrl.vel.y=0; ctrl.vel.z=0;
/* drive 5 frames 16ms apart starting at 300ms (post-reload, < 1000) */
storedLoop(300);
const x0 = ctrl.pos.x, z0 = ctrl.pos.z;
fireWin('keydown', { key:'w', repeat:false, preventDefault(){} });
storedLoop(316); storedLoop(332); storedLoop(348); storedLoop(364);
fireWin('keyup', { key:'w' });
const moved = Math.hypot(ctrl.pos.x-x0, ctrl.pos.z-z0);
/* walkSpeed 3.4 m/s * ~0.064s => ~0.2m; must NOT be ~1000x (hundreds of m) */
ok(moved < 3, 'early sub-1000 ms stamps do NOT blow up movement (moved '+moved.toFixed(3)+'m)');
ok(moved > 0.001, 'movement actually advances (moved '+moved.toFixed(3)+'m)');

/* ===== 3. debris gravity + terrain collision + bounded recycle ===== */
const sp = world.spawn;
const cx=Math.floor(sp.x), cz=Math.floor(sp.z)+3;
ctrl.place((cx+0.5)*V, (world.surfaceY(cx,cz)+1)*V, (cz+0.5)*V, 0);
ctrl.pitch = -1.0;
const before = player.stats().debris;
const swung = player.swing();
const after = player.stats().debris;
ok(swung && after>before, 'swing spawns debris (+'+(after-before)+')');
/* run frames via absolute-ms loop so gravity integrates; watch debris fall+recycle */
let minD = after, sawFall=false;
let t = 500;
for (let i=0;i<400;i++){ t+=16; storedLoop(t); const d=player.stats().debris; if(d<minD)minD=d; if(d===0)break; }
ok(minD < after || player.stats().debris===0, 'debris settles/recycles over time (min '+minD+')');

/* ===== 4. click-vs-drag, both from a known-good carve stance ===== */
/* stand on solid ground looking down so the raycast definitely hits */
const ccx = Math.floor(world.spawn.x), ccz = Math.floor(world.spawn.z) - 3;
function stance() {
  ctrl.place((ccx + 0.5) * V, (world.surfaceY(ccx, ccz) + 1) * V, (ccz + 0.5) * V, 0);
  ctrl.pitch = -0.9;
  t += 16; storedLoop(t);   /* settle frame, no key held */
}

/* (a) a real DRAG then release must NOT carve from this stance */
stance();
const baseDrag = world.undoDepth();
fireDom('mousedown', { clientX:100, clientY:100 });
fireWin('mousemove', { clientX:100, clientY:160 });  /* 60px vertical drag */
fireWin('mousemove', { clientX:100, clientY:220 });
fireWin('mouseup', { clientX:100, clientY:220 });
t += 16; storedLoop(t);
ok(world.undoDepth() === baseDrag, 'drag-then-release does NOT carve (no swing)');

/* (b) a STILL click from the same stance MUST carve exactly one swing */
stance();
const baseClick = world.undoDepth();
fireDom('mousedown', { clientX:100, clientY:100 });
fireWin('mouseup', { clientX:100, clientY:101 });   /* 1px = click */
t += 16; storedLoop(t);
ok(world.undoDepth() === baseClick + 1, 'a still click DOES carve (one swing queued)');
/* cleanup so we leave no residue */
if (world.undoDepth() > baseClick) player.undo();

/* ===== 5. debris collision works in streamed (far/negative) terrain ===== */
/* pick a far column well outside the valley, confirm world.get load-on-reads
   it and debrisSolid-style collision would catch the cube */
const farX = -260, farZ = 180;
const farTop = world.surfaceY(farX, farZ);   /* generates the chunk on demand */
ok(farTop > 0, 'streamed far column generates and has a surface (y='+farTop+')');
/* the carved debris in the valley test used world.get which covers both; here
   we just prove the same accessor resolves far terrain without falling through */
const solidBelow = world.get(farX, farTop, farZ) !== 0;
ok(solidBelow, 'world.get reads solid voxels in streamed terrain (no fall-through)');

let pass=0, fail=0;
results.forEach(([c,m])=>{ if(c){pass++;console.log('  ok   '+m);} else {fail++;console.log('  FAIL '+m);} });
console.log('probe: '+pass+' passed, '+fail+' failed');
process.exit(fail?1:0);