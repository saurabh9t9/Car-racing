import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';
import type { WaterRenderMode } from '../shared/graphicsQuality';

let cachedWaterNormalMap: THREE.DataTexture | null = null;

/**
 * Generates a tileable 256x256 tangent-space wave normal map using integer-period harmonics
 * so both Water.js and the lightweight flowing water shader wrap without visible seams.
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

const FLOW_WATER_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uDistortionScale;

varying vec3 vWorldPos;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  // Subtle GPU-cheap travelling surface swell keeping inner shore calm
  float swell = sin(worldPosition.x * 0.085 + uTime * 1.35) * cos(worldPosition.z * 0.075 - uTime * 1.1);
  worldPosition.y += swell * clamp(uDistortionScale * 0.02, 0.015, 0.09);
  vWorldPos = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const FLOW_WATER_FRAGMENT = /* glsl */ `
uniform sampler2D uNormalSampler;
uniform float uTime;
uniform vec2 uFlowVelocity;
uniform vec3 uWaterColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uRippleScale;
uniform float uDistortionScale;
uniform float uAlpha;

varying vec3 vWorldPos;

void main() {
  vec2 wp = vWorldPos.xz;
  float tileScale = 0.03 * clamp(uRippleScale, 0.8, 5.0);

  // Dual-layer scrolling normals at incommensurate ratios (zero periodic stripe artifacts)
  vec2 uv1 = wp * tileScale + uFlowVelocity * uTime * 0.44;
  vec2 crossVel = vec2(-uFlowVelocity.y * 0.74, uFlowVelocity.x * 0.91);
  vec2 uv2 = wp * (tileScale * 1.618) + crossVel * uTime * 0.36;

  vec2 n1xy = texture2D(uNormalSampler, uv1).xy * 2.0 - 1.0;
  vec2 n2xy = texture2D(uNormalSampler, uv2).xy * 2.0 - 1.0;

  float bumpStrength = clamp(0.18 + uDistortionScale * 0.08, 0.16, 0.58);
  vec2 combinedXZ = (n1xy + n2xy * 0.75) * bumpStrength;
  vec3 normal = normalize(vec3(combinedXZ.x, 1.0, combinedXZ.y));

  vec3 viewVec = cameraPosition - vWorldPos;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.001);

  // Fast Schlick Fresnel approximation using pure multiplications (zero pow calls)
  float NdotV = max(dot(normal, viewDir), 0.0);
  float oneMinusN = 1.0 - NdotV;
  float oneMinusN2 = oneMinusN * oneMinusN;
  float fresnel = 0.04 + 0.64 * (oneMinusN2 * oneMinusN2);

  vec3 reflDir = reflect(-viewDir, normal);
  float skyArc = smoothstep(0.0, 0.72, clamp(reflDir.y, 0.0, 1.0));
  vec3 cleanHorizon = mix(uSkyHorizon, mix(uWaterColor, vec3(0.48, 0.7, 0.88), 0.38), 0.34);
  vec3 skyReflect = mix(cleanHorizon, uSkyZenith, skyArc);

  // Organic current shimmer & crest foam
  float crestSum = (n1xy.x * n2xy.y + n2xy.x * n1xy.y) * 0.5 + 0.5;
  float rippleFoam = smoothstep(0.62, 0.88, crestSum + (n1xy.y + n2xy.x) * 0.22);
  float subsurface = clamp(0.48 + (n1xy.y - n2xy.x) * 0.28 + (1.0 - fresnel) * 0.25, 0.0, 1.0);
  vec3 bodyColor = mix(uDeepColor, uWaterColor * 1.24, subsurface);

  vec3 waterRgb = mix(bodyColor, skyReflect, clamp(fresnel, 0.04, 0.62));
  vec3 foamColor = mix(uWaterColor * 1.28, cleanHorizon, 0.58);
  waterRgb += foamColor * rippleFoam * clamp(0.05 + uDistortionScale * 0.022, 0.04, 0.13);

  // Fast sun/moon specular glint via repeated squaring (zero pow calls)
  vec3 sunDir = normalize(uSunDir);
  vec3 halfVec = normalize(sunDir + viewDir);
  float ndh = max(dot(normal, halfVec), 0.0);
  float s2 = ndh * ndh;
  float s4 = s2 * s2;
  float s8 = s4 * s4;
  float s16 = s8 * s8;
  float s64 = s16 * s16 * s16 * s16;
  waterRgb += uSunColor * (s64 * 0.65 + s16 * 0.06);

  // Analytical FogExp2 blend matching Three.js scene.fog
  float fogFactor = 1.0 - exp2(-uFogDensity * uFogDensity * dist * dist * 1.442695);
  waterRgb = mix(waterRgb, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(waterRgb, clamp(uAlpha, 0.0, 1.0));
}
`;

export interface ReflectiveWaterOptions {
  sunDirection?: THREE.Vector3;
  sunColor?: number | THREE.Color;
  waterColor?: number | THREE.Color;
  skyHorizonColor?: number | THREE.Color;
  skyZenithColor?: number | THREE.Color;
  fogColor?: number | THREE.Color;
  fogDensity?: number;
  distortionScale?: number;
  alpha?: number;
  fog?: boolean;
  rippleSize?: number;
  isSoftwareGl?: boolean;
  textureSize?: number;
  renderMode?: WaterRenderMode;
}

export interface WaterUpdateOptions {
  dt?: number;
  waveSpeed?: number;
  sunDirection?: THREE.Vector3;
  sunColor?: THREE.Color | number;
  waterColor?: THREE.Color | number;
  skyHorizonColor?: THREE.Color | number;
  skyZenithColor?: THREE.Color | number;
  fogColor?: THREE.Color | number;
  fogDensity?: number;
  distortionScale?: number;
  rippleSize?: number;
}

export interface ManagedWaterSurface {
  group: THREE.Group;
  getRenderMode: () => WaterRenderMode;
  setRenderMode: (mode: WaterRenderMode) => void;
  update: (opts: WaterUpdateOptions) => void;
  dispose: () => void;
}

function assignColor(target: THREE.Color, src: THREE.Color | number | undefined): void {
  if (src === undefined) return;
  if (typeof src === 'number') target.setHex(src);
  else target.copy(src);
}

export function createReflectiveWater(
  geometry: THREE.BufferGeometry,
  opts: ReflectiveWaterOptions = {},
): Water {
  const isMobile =
    typeof window !== 'undefined' && Math.min(window.innerWidth || 1280, window.innerHeight || 720) < 760;
  const rtSize = opts.textureSize ?? (opts.isSoftwareGl || isMobile ? 128 : 256);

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
  water.matrixAutoUpdate = false;
  water.updateMatrix();
  if (water.material?.uniforms?.size) {
    water.material.uniforms.size.value = opts.rippleSize ?? 2.6;
  }

  // Throttle the expensive planar scene reflection pass (~30 Hz) while waves animate at full 120+ FPS
  const origOnBeforeRender = water.onBeforeRender;
  let lastMirrorUpdateAt = 0;
  let hasInitialMirrorPass = false;
  water.onBeforeRender = function throttledWaterReflection(
    renderer,
    scene,
    camera,
    geom,
    material,
    group,
  ) {
    const now = performance.now();
    if (!hasInitialMirrorPass || now - lastMirrorUpdateAt >= 32) {
      hasInitialMirrorPass = true;
      lastMirrorUpdateAt = now;
      origOnBeforeRender.call(this, renderer, scene, camera, geom, material, group);
    }
  };

  water.userData.isProceduralWater = true;
  water.userData.sharedEnvGeo = true;
  water.userData.sharedEnvMat = true;
  return water;
}

export function updateReflectiveWater(
  water: Water,
  opts: WaterUpdateOptions,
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
    assignColor(uniforms.sunColor.value as THREE.Color, opts.sunColor);
  }
  if (opts.waterColor !== undefined && uniforms.waterColor?.value) {
    assignColor(uniforms.waterColor.value as THREE.Color, opts.waterColor);
  }
  if (opts.distortionScale !== undefined && uniforms.distortionScale) {
    uniforms.distortionScale.value = opts.distortionScale;
  }
  if (opts.rippleSize !== undefined && uniforms.size) {
    uniforms.size.value = opts.rippleSize;
  }
}

export function disposeReflectiveWater(water: Water, disposeGeometry = true): void {
  if (disposeGeometry) {
    water.geometry?.dispose();
  }
  const uniforms = water.material?.uniforms;
  const mirrorTex = uniforms?.mirrorSampler?.value as THREE.Texture | undefined;
  if (mirrorTex && typeof mirrorTex.dispose === 'function') {
    mirrorTex.dispose();
  }
  water.material?.dispose();
}

/**
 * Dual-mode water wrapper:
 * - 'lightweight-flow' (Low / Medium / Software WebGL): fast custom GLSL flowing wave shader with 0 extra render passes.
 * - 'planar-reflective' (High / Ultra GPU): full Three.js Water.js planar mirror reflections, lazily built & disposed on switch.
 */
export function createManagedWater(
  geometry: THREE.BufferGeometry,
  opts: ReflectiveWaterOptions = {},
): ManagedWaterSurface {
  const group = new THREE.Group();
  group.name = 'managed-water-surface';
  group.userData.isProceduralWater = true;
  group.userData.sharedEnvGeo = true;
  group.userData.sharedEnvMat = true;

  const initialWaterCol = new THREE.Color(opts.waterColor ?? 0x0b789e);
  const initialDeepCol = initialWaterCol.clone().multiplyScalar(0.58);
  const initialSkyHorizon = new THREE.Color(opts.skyHorizonColor ?? 0x7cb8e8);
  const initialSkyZenith = new THREE.Color(opts.skyZenithColor ?? 0x1d4e89);
  const initialFogCol = new THREE.Color(opts.fogColor ?? 0x89bae8);
  const initialSunCol = new THREE.Color(opts.sunColor ?? 0xfff4df);
  const initialSunDir = opts.sunDirection?.clone().normalize() ?? new THREE.Vector3(0.6, 0.7, 0.35).normalize();

  const alpha = opts.alpha ?? 0.96;
  let currentDistortion = opts.distortionScale ?? 2.0;
  let currentRippleSize = opts.rippleSize ?? 2.6;
  let elapsedTime = 0;

  const flowMat = new THREE.ShaderMaterial({
    uniforms: {
      uNormalSampler: { value: getProceduralWaterNormalMap() },
      uTime: { value: 0 },
      uFlowVelocity: { value: new THREE.Vector2(0.085, 0.048) },
      uWaterColor: { value: initialWaterCol.clone() },
      uDeepColor: { value: initialDeepCol },
      uSkyHorizon: { value: initialSkyHorizon },
      uSkyZenith: { value: initialSkyZenith },
      uFogColor: { value: initialFogCol },
      uFogDensity: { value: opts.fogDensity ?? 0.0018 },
      uSunDir: { value: initialSunDir.clone() },
      uSunColor: { value: initialSunCol.clone() },
      uRippleScale: { value: currentRippleSize },
      uDistortionScale: { value: currentDistortion },
      uAlpha: { value: alpha },
    },
    vertexShader: FLOW_WATER_VERTEX,
    fragmentShader: FLOW_WATER_FRAGMENT,
    transparent: alpha < 0.995,
    depthWrite: true,
    fog: false,
  });

  const flowMesh = new THREE.Mesh(geometry, flowMat);
  flowMesh.rotation.x = -Math.PI * 0.5;
  flowMesh.userData.isProceduralWater = true;
  flowMesh.userData.sharedEnvGeo = true;
  flowMesh.userData.sharedEnvMat = true;
  group.add(flowMesh);

  let mode: WaterRenderMode = opts.renderMode ?? (opts.isSoftwareGl ? 'lightweight-flow' : 'planar-reflective');
  let reflectiveWater: Water | null = null;

  const ensureReflectiveWater = () => {
    if (reflectiveWater) return;
    reflectiveWater = createReflectiveWater(geometry, {
      ...opts,
      waterColor: flowMat.uniforms.uWaterColor.value as THREE.Color,
      sunColor: flowMat.uniforms.uSunColor.value as THREE.Color,
      sunDirection: flowMat.uniforms.uSunDir.value as THREE.Vector3,
      distortionScale: currentDistortion,
      rippleSize: currentRippleSize,
      alpha,
    });
    if (reflectiveWater.material?.uniforms?.time) {
      reflectiveWater.material.uniforms.time.value = elapsedTime;
    }
    group.add(reflectiveWater);
  };

  const applyMode = (nextMode: WaterRenderMode) => {
    mode = nextMode;
    if (mode === 'planar-reflective') {
      ensureReflectiveWater();
      if (reflectiveWater) reflectiveWater.visible = true;
      flowMesh.visible = false;
    } else {
      flowMesh.visible = true;
      if (reflectiveWater) {
        group.remove(reflectiveWater);
        disposeReflectiveWater(reflectiveWater, false);
        reflectiveWater = null;
      }
    }
  };

  applyMode(mode);

  return {
    group,
    getRenderMode: () => mode,
    setRenderMode: (nextMode: WaterRenderMode) => {
      if (nextMode === mode) return;
      applyMode(nextMode);
    },
    update: (uOpts: WaterUpdateOptions) => {
      const waveSpeed = uOpts.waveSpeed ?? 0.75;
      if (uOpts.dt && uOpts.dt > 0) {
        elapsedTime += uOpts.dt * waveSpeed;
      }
      if (uOpts.distortionScale !== undefined) {
        currentDistortion = uOpts.distortionScale;
      }
      if (uOpts.rippleSize !== undefined) {
        currentRippleSize = uOpts.rippleSize;
      }

      const fu = flowMat.uniforms;
      fu.uTime.value = elapsedTime;
      fu.uDistortionScale.value = currentDistortion;
      fu.uRippleScale.value = currentRippleSize;
      if (uOpts.sunDirection) {
        (fu.uSunDir.value as THREE.Vector3).copy(uOpts.sunDirection).normalize();
      }
      if (uOpts.sunColor !== undefined) {
        assignColor(fu.uSunColor.value as THREE.Color, uOpts.sunColor);
      }
      if (uOpts.waterColor !== undefined) {
        const wc = fu.uWaterColor.value as THREE.Color;
        assignColor(wc, uOpts.waterColor);
        (fu.uDeepColor.value as THREE.Color).copy(wc).multiplyScalar(0.56);
      }
      if (uOpts.skyHorizonColor !== undefined) {
        assignColor(fu.uSkyHorizon.value as THREE.Color, uOpts.skyHorizonColor);
      }
      if (uOpts.skyZenithColor !== undefined) {
        assignColor(fu.uSkyZenith.value as THREE.Color, uOpts.skyZenithColor);
      }
      if (uOpts.fogColor !== undefined) {
        assignColor(fu.uFogColor.value as THREE.Color, uOpts.fogColor);
      }
      if (uOpts.fogDensity !== undefined) {
        fu.uFogDensity.value = uOpts.fogDensity;
      }

      if (reflectiveWater && mode === 'planar-reflective') {
        updateReflectiveWater(reflectiveWater, {
          dt: uOpts.dt,
          waveSpeed,
          sunDirection: uOpts.sunDirection,
          sunColor: uOpts.sunColor,
          waterColor: fu.uWaterColor.value as THREE.Color,
          distortionScale: currentDistortion,
          rippleSize: currentRippleSize,
        });
      }
    },
    dispose: () => {
      if (reflectiveWater) {
        group.remove(reflectiveWater);
        disposeReflectiveWater(reflectiveWater, false);
        reflectiveWater = null;
      }
      flowMat.dispose();
      geometry.dispose();
    },
  };
}
