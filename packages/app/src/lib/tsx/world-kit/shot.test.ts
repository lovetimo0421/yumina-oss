import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { closeUp, defaultAperture, findHead, pose, pushAmount, screenFov, shotPose, type Shot } from "./shot";
import { LEVELS, levelAfterSlow, LOOKS, mergeLook } from "./look";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

function makeShot(o: Partial<Shot> = {}): Shot {
  const head = new THREE.Vector3(0, 1.55, 0);
  return { from: new THREE.Vector3(0, 1.45, 2.5), at: () => head, fov: 22, focus: null, aperture: 2, push: 0, ease: 0, start: 0, prev: null, ...o };
}

test("a shot focuses on what it looks at, follows the push in, and keeps a number as metres", () => {
  const s = makeShot();
  const p = shotPose(s, 0, 16 / 9);
  assert.ok(near(p.focus, Math.hypot(2.5, 0.1)), `focus ${p.focus}`);
  assert.ok(near(p.fov, 22));
  // The camera looks along -z toward the head.
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quat);
  assert.ok(fwd.z < -0.99, `forward ${fwd.toArray()}`);

  const pushed = makeShot({ push: 0.3 });
  const later = shotPose(pushed, 20, 16 / 9);
  assert.ok(later.pos.z < 2.5 && later.focus < p.focus, "the push moves in and the focus follows");
  assert.ok(near(later.focus, later.pos.distanceTo(new THREE.Vector3(0, 1.55, 0))));
  assert.ok(later.fov < 22);

  assert.equal(shotPose(makeShot({ focus: 7 }), 0, 1.6).focus, 7);
  const elsewhere = new THREE.Vector3(0, 1.55, -3);
  assert.ok(near(shotPose(makeShot({ focus: () => elsewhere }), 0, 1.6).focus, new THREE.Vector3(0, 1.45, 2.5).distanceTo(elsewhere)));
});

test("a shot eases from the view before it and lands exactly on its own", () => {
  const prev = pose();
  prev.pos.set(3, 1.6, 3); prev.fov = 66; prev.focus = 4; prev.aperture = 0;
  const s = makeShot({ ease: 1, prev, start: 10 });
  const start = shotPose(s, 10, 1.6);
  assert.ok(start.pos.distanceTo(prev.pos) < 1e-6 && near(start.fov, 66) && near(start.aperture, 0));
  const mid = shotPose(s, 10.5, 1.6);
  assert.ok(mid.fov < 66 && mid.fov > 22 && mid.aperture > 0 && mid.aperture < 2);
  const end = shotPose(s, 11.2, 1.6);
  assert.ok(end.pos.distanceTo(s.from) < 1e-6 && near(end.fov, 22) && near(end.aperture, 2));
});

test("a tall screen widens the lens so the face still fits, up to a limit", () => {
  assert.equal(screenFov(22, 16 / 9), 22);
  assert.ok(near(screenFov(22, 390 / 844), 22 * 1.9));
  assert.ok(screenFov(60, 0.4) <= 78);
  assert.equal(pushAmount(100, 0), 0);
  assert.ok(pushAmount(0, 0.2) === 0 && pushAmount(30, 0.2) > 0.19);
  assert.ok(defaultAperture(20) > defaultAperture(50));
});

test("a close-up stands on the viewer's side of the head, a little low", () => {
  const head = new THREE.Vector3(1, 1.5, 1);
  const { from, at } = closeUp(head, new THREE.Vector3(1, 1.6, 6));
  assert.ok(from.z > head.z + 2 && from.y < head.y);
  assert.ok(near(from.distanceTo(head), Math.hypot(2.6, 0.35, 0.1), 1e-6));
  assert.ok(at.y < head.y);
  // A viewer standing close: the camera stays on their side of the head and the lens widens to frame the same.
  const tight = closeUp(head, new THREE.Vector3(1, 1.6, 2.2));
  assert.ok(tight.from.z <= 2.2 && tight.fov > 22, `fov ${tight.fov}`);
  assert.ok(near(closeUp(head, new THREE.Vector3(1, 1.6, 9)).fov, 22, 1e-6));
});

test("depth of field is off by default and broadcast merges like any preset", () => {
  for (const name of Object.keys(LOOKS)) assert.equal(mergeLook(name).aperture, 0, name);
  assert.equal(mergeLook(undefined).aperture, 0);
  const b = mergeLook({ preset: "broadcast", aperture: 2, focus: 3 });
  assert.equal(b.grain, LOOKS.broadcast.grain);
  assert.ok(b.grain < LOOKS.gloomy.grain && b.fringe < LOOKS.gloomy.fringe);
  assert.equal(b.aperture, 2);
  assert.equal(b.focus, 3);
  assert.equal(b.nearBlur, 0.6);
  assert.equal(mergeLook({ aperture: -1 }).aperture, 0);
  assert.equal(mergeLook({ nearBlur: 4 }).nearBlur, 1);
  assert.equal(mergeLook("no-such-look").exposure, LOOKS.gloomy.exposure);
});

test("slow frames step the level down and the two lowest levels leave depth of field out", () => {
  assert.equal(LEVELS[0].dof, true);
  assert.equal(LEVELS[1].dof, true, "touch screens start at level 1 with depth of field");
  assert.deepEqual(LEVELS.slice(-2).map((l) => l.dof), [false, false]);
  assert.equal(levelAfterSlow(0, 16), 0);
  assert.equal(levelAfterSlow(0, 30), 1);
  assert.equal(levelAfterSlow(2, 30), 3);
  assert.equal(LEVELS[levelAfterSlow(2, 30)].dof, false);
  assert.equal(levelAfterSlow(1, 80), 3);
  assert.equal(levelAfterSlow(4, 80), 4);
});

function figure(o: { legs: number; body: [number, number]; neck: [number, number]; head: number; shoulders: number }) {
  // A standing figure from simple parts, each cut into many rows so every slice has points in it.
  const g = new THREE.Group();
  const part = (geo: THREE.BufferGeometry, y: number) => { const m = new THREE.Mesh(geo); m.position.y = y; g.add(m); };
  part(new THREE.BoxGeometry(o.shoulders * 0.8, o.legs, 0.2, 1, 30, 1), o.legs / 2);
  part(new THREE.BoxGeometry(o.shoulders, o.body[1] - o.body[0], 0.25, 1, 30, 1), (o.body[0] + o.body[1]) / 2);
  part(new THREE.CylinderGeometry(0.06, 0.06, o.neck[1] - o.neck[0], 12, 12), (o.neck[0] + o.neck[1]) / 2);
  part(new THREE.SphereGeometry(o.head, 24, 24), o.neck[1] + o.head * 0.9);
  return g;
}

test("the head is found from the figure's shape, life-size or big-headed", () => {
  const person = figure({ legs: 0.82, body: [0.82, 1.45], neck: [1.45, 1.53], head: 0.11, shoulders: 0.42 });
  person.position.set(2, 0, -1);
  person.rotation.y = 1.2;
  const a = findHead(person);
  assert.ok(a, "found");
  assert.ok(Math.abs(a!.y - 1.62) < 0.05, `life-size head at ${a!.y}`);
  assert.ok(a!.size > 0.15 && a!.size < 0.3, `size ${a!.size}`);

  const chibi = figure({ legs: 0.5, body: [0.5, 1.05], neck: [1.05, 1.15], head: 0.33, shoulders: 0.36 });
  const b = findHead(chibi);
  assert.ok(b, "found");
  const top = 1.15 + 0.33 * 1.9;
  assert.ok(Math.abs(b!.y - (1.15 + 0.33 * 0.9)) < 0.1, `big head at ${b!.y}, top ${top}`);
  assert.ok(b!.size > 0.5, `size ${b!.size}`);

  // A box (a crate, a statue block) has no neck.
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1, 0.6, 1, 30, 1));
  assert.equal(findHead(crate), null);
});

test("a bigger head is framed from further away", () => {
  const head = new THREE.Vector3(0, 1.5, 0), viewer = new THREE.Vector3(0, 1.6, 5);
  const small = closeUp(head, viewer, 0.24), big = closeUp(head, viewer, 0.6);
  assert.ok(big.from.distanceTo(head) > small.from.distanceTo(head) * 1.4);
});
