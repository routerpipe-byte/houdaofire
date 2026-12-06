import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {Simulation} from '../src/game/simulation';
import {createViewWeapon, updateViewWeapon, VIEW_AIM} from '../src/render/weapons';
import {WEAPON_VIEW_OFFSETS} from '../src/render/weaponFraming';

// 用户：「枪支的枪管和屏幕中心的准星没有在一条直线上」。枪在右下角，枪管的延长线按透视要正好穿过屏幕中心。
test('第一人称：每把枪静止时枪管的延长线穿过屏幕中心的准星', () => {
  assert.equal(VIEW_AIM.yaw, 0); assert.equal(VIEW_AIM.pitch, 0);
  const actor = new Simulation(42).state.player; actor.shotTime = -10; actor.moving = false;
  const camera = new THREE.PerspectiveCamera(56, 16 / 9, .02, 5); camera.updateMatrixWorld();
  for (const kind of ['m4', 'smg', 'shotgun', 'sniper', 'pistol', 'deagle', 'glock'] as const) {
    const view = createViewWeapon(kind), root = new THREE.Group(); root.add(view);
    const offset = WEAPON_VIEW_OFFSETS[kind]; root.position.set(offset.x, offset.y, offset.z);
    actor.weapon = kind; actor.guns[kind].reloadLeft = 0; updateViewWeapon(view, actor, 5, 0);
    root.updateMatrixWorld(true);
    const muzzle = view.getObjectByName('muzzle')!;
    const at = muzzle.getWorldPosition(new THREE.Vector3()), dir = muzzle.getWorldDirection(new THREE.Vector3());
    const far = at.clone().addScaledVector(dir, -500).project(camera), near = at.clone().project(camera);
    // 屏幕中心（0,0）到「枪口 → 远点」这条线的距离，单位是半个屏幕宽；0.002 约等于 1280 宽画面上的 1 个像素
    const dx = far.x - near.x, dy = far.y - near.y, miss = Math.abs(near.x * dy - near.y * dx) / Math.hypot(dx, dy);
    assert.ok(miss < .002, `${kind} 的枪管延长线离准星 ${miss.toFixed(4)}`);
    assert.ok(near.x > 0 && near.y < 0, `${kind} 的枪口应该在准星的右下方`);
  }
});
