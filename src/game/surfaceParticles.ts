import * as THREE from 'three';
import type { SurfaceType } from '../shared/types';
import { getSurfaceProfile } from '../shared/surfacePhysics';

interface ParticleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  baseScale: number;
}

const MAX_PARTICLES = 96;
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

/**
 * Zero-GC pooled InstancedMesh emitter for tire drift smoke and off-road surface dust/spray/snow.
 */
export class SurfaceParticleSystem {
  public readonly mesh: THREE.InstancedMesh;
  private slots: ParticleSlot[] = [];
  private cursor = 0;
  private spawnAccum = 0;

  constructor() {
    const geo = new THREE.DodecahedronGeometry(0.28, 0);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.slots.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.5,
        baseScale: 0.5,
      });
      _dummy.position.set(0, -999, 0);
      _dummy.scale.setScalar(0.001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      _color.setHex(0xd6d3d1);
      this.mesh.setColorAt(i, _color);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public emitForVehicle(
    x: number,
    y: number,
    z: number,
    heading: number,
    speed: number,
    surface: SurfaceType,
    driftFactor: number,
    dt: number,
  ): void {
    const absSpeed = Math.abs(speed);
    if (absSpeed < 5.5) return;

    const isOffroad = surface !== 'asphalt' && surface !== 'wet_asphalt';
    const isDrifting = driftFactor > 0.24;
    if (!isOffroad && !isDrifting) return;

    const rate = isDrifting ? 34 : isOffroad ? Math.min(28, absSpeed * 0.55) : 0;
    this.spawnAccum += rate * dt;
    if (this.spawnAccum < 1) return;

    const count = Math.min(3, Math.floor(this.spawnAccum));
    this.spawnAccum -= count;

    const profile = getSurfaceProfile(surface);
    const tint = isDrifting && !isOffroad ? 0xe5e7eb : profile.particleColor;
    const fwdX = Math.sin(heading);
    const fwdZ = Math.cos(heading);
    const leftX = Math.cos(heading);
    const leftZ = -Math.sin(heading);

    for (let k = 0; k < count; k++) {
      const side = (this.cursor % 2 === 0 ? 1 : -1) * 0.78;
      const idx = this.cursor % MAX_PARTICLES;
      this.cursor++;
      const slot = this.slots[idx];

      slot.active = true;
      slot.x = x - fwdX * 1.35 + leftX * side + (Math.random() - 0.5) * 0.22;
      slot.y = y + 0.16 + Math.random() * 0.12;
      slot.z = z - fwdZ * 1.35 + leftZ * side + (Math.random() - 0.5) * 0.22;
      slot.vx = -fwdX * absSpeed * 0.16 + (Math.random() - 0.5) * 1.6;
      slot.vy = 1.15 + Math.random() * 1.25 + (surface === 'shallow_water' || surface === 'deep_water' ? 1.1 : 0);
      slot.vz = -fwdZ * absSpeed * 0.16 + (Math.random() - 0.5) * 1.6;
      slot.age = 0;
      slot.life = isDrifting ? 0.52 + Math.random() * 0.22 : 0.42 + Math.random() * 0.24;
      slot.baseScale = isDrifting ? 0.55 : 0.68;

      _color.setHex(tint);
      this.mesh.setColorAt(idx, _color);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public update(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyChanged = true;
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.mesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }

      const t = s.age / s.life;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.vx *= Math.max(0, 1 - 2.6 * dt);
      s.vz *= Math.max(0, 1 - 2.6 * dt);
      s.vy -= 1.8 * dt;

      const scale = s.baseScale * (0.65 + t * 1.65) * (1 - t * 0.65);
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(s.age * 1.8, s.age * 2.2, 0);
      _dummy.scale.setScalar(Math.max(0.01, scale));
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
    }

    if (anyChanged) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public reset(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.slots[i].active = false;
      _dummy.position.set(0, -999, 0);
      _dummy.scale.setScalar(0.001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.spawnAccum = 0;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
