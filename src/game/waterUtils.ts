import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';

let cachedWaterNormalMap: THREE.DataTexture | null = null;

/**
 * Generates a tileable 256x256 tangent-space wave normal map using integer-period harmonics
 * so Water.js UV scrolling wraps without visible seams or external network URLs.
 */
export function getProceduralWaterNormalMap(): THREE.DataTexture {
  if (cachedWaterNormalMap) return cachedWaterNormalMap;

  const size = 256;
  const heights = new Float32Array(size * size);
  const twoPi = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const h =
        Math.sin(twoPi * (2 * u + 1 * v)) * 0.34 +
        Math.cos(twoPi * (3 * u - 2 * v + 0.15)) * 0.25 +
        Math.sin(twoPi * (5 * u + 4 * v + 0.37)) * 0.16 +
        Math.cos(twoPi * (7 * u - 6 * v + 0.61)) * 0.11 +
        Math.sin(twoPi * (11 * u + 9 * v + 0.23)) * 0.07 +
        Math.cos(twoPi * (13 * u - 11 * v + 0.82)) * 0.05;
      heights[y * size + x] = h;
    }
  }

  const data = new Uint8Array(size * size * 4);
  const strength = 2.6;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const dX = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dY = (heights[yp * size + x] - heights[ym * size + x]) * strength;

      let nx = -dX;
      let ny = -dY;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx + 0] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;

  cachedWaterNormalMap = tex;
  return tex;
}

export interface ReflectiveWaterOptions {
  sunDirection?: THREE.Vector3;
  sunColor?: number | THREE.Color;
  waterColor?: number | THREE.Color;
  distortionScale?: number;
  alpha?: number;
  fog?: boolean;
  rippleSize?: number;
  isSoftwareGl?: boolean;
  textureSize?: number;
}

export function createReflectiveWater(
  geometry: THREE.BufferGeometry,
  opts: ReflectiveWaterOptions = {},
): Water {
  const isMobile =
    typeof window !== 'undefined' && Math.min(window.innerWidth || 1280, window.innerHeight || 720) < 760;
  const rtSize = opts.textureSize ?? (opts.isSoftwareGl ? 128 : isMobile ? 256 : 512);

  const water = new Water(geometry, {
    textureWidth: rtSize,
    textureHeight: rtSize,
    waterNormals: getProceduralWaterNormalMap(),
    sunDirection: opts.sunDirection?.clone().normalize() ?? new THREE.Vector3(0.707, 0.707, 0.0),
    sunColor: opts.sunColor ?? 0xfff4df,
    waterColor: opts.waterColor ?? 0x0b789e,
    distortionScale: opts.distortionScale ?? 2.0,
    alpha: opts.alpha ?? 0.96,
    fog: opts.fog ?? true,
  });

  // Water.js expects XY-plane geometry facing +Z, rotated -90deg around X onto XZ ground plane
  water.rotation.x = -Math.PI * 0.5;
  if (water.material?.uniforms?.size) {
    water.material.uniforms.size.value = opts.rippleSize ?? 2.6;
  }

  // Prevent generic group.traverse disposal from breaking shared normalSampler or missing mirrorSampler
  water.userData.isProceduralWater = true;
  water.userData.sharedEnvGeo = true;
  water.userData.sharedEnvMat = true;
  return water;
}

export function updateReflectiveWater(
  water: Water,
  opts: {
    dt?: number;
    waveSpeed?: number;
    sunDirection?: THREE.Vector3;
    sunColor?: THREE.Color | number;
    waterColor?: THREE.Color | number;
    distortionScale?: number;
    rippleSize?: number;
  },
): void {
  const uniforms = water.material?.uniforms;
  if (!uniforms) return;

  if (opts.dt && opts.dt > 0 && uniforms.time) {
    uniforms.time.value += opts.dt * (opts.waveSpeed ?? 0.75);
  }
  if (opts.sunDirection && uniforms.sunDirection?.value) {
    (uniforms.sunDirection.value as THREE.Vector3).copy(opts.sunDirection).normalize();
  }
  if (opts.sunColor !== undefined && uniforms.sunColor?.value) {
    const sc = uniforms.sunColor.value as THREE.Color;
    if (typeof opts.sunColor === 'number') sc.setHex(opts.sunColor);
    else sc.copy(opts.sunColor);
  }
  if (opts.waterColor !== undefined && uniforms.waterColor?.value) {
    const wc = uniforms.waterColor.value as THREE.Color;
    if (typeof opts.waterColor === 'number') wc.setHex(opts.waterColor);
    else wc.copy(opts.waterColor);
  }
  if (opts.distortionScale !== undefined && uniforms.distortionScale) {
    uniforms.distortionScale.value = opts.distortionScale;
  }
  if (opts.rippleSize !== undefined && uniforms.size) {
    uniforms.size.value = opts.rippleSize;
  }
}

export function disposeReflectiveWater(water: Water): void {
  water.geometry?.dispose();
  const uniforms = water.material?.uniforms;
  const mirrorTex = uniforms?.mirrorSampler?.value as THREE.Texture | undefined;
  if (mirrorTex && typeof mirrorTex.dispose === 'function') {
    mirrorTex.dispose();
  }
  water.material?.dispose();
}
