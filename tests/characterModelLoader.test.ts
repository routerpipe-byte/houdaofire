import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {prepareCharacterMaterials} from '../src/render/characterModelLoader';

test('PBR conversion retains maps and authored normals; basic material receives lighting',()=>{
 const scene=new THREE.Group(),geometry=new THREE.BoxGeometry();
 const material=new THREE.MeshStandardMaterial({map:new THREE.Texture(),normalMap:new THREE.Texture(),roughnessMap:new THREE.Texture(),metalnessMap:new THREE.Texture()});
 const mesh=new THREE.Mesh(geometry,material);scene.add(mesh);
 const basic=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({map:new THREE.Texture()}));scene.add(basic);
 const normal=geometry.attributes.normal;prepareCharacterMaterials(scene);
 assert.equal(mesh.geometry.attributes.normal,normal);
 assert.equal(mesh.material.normalMap,material.normalMap);assert.equal(mesh.material.roughnessMap,material.roughnessMap);
 assert.equal(mesh.material.map?.colorSpace,THREE.SRGBColorSpace);assert.equal(mesh.material.normalMap?.colorSpace,THREE.NoColorSpace);
 assert.ok(basic.material instanceof THREE.MeshStandardMaterial);assert.equal(mesh.material.flatShading,false);
});
