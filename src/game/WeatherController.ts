import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  NormalPass,
  RenderPass,
  SSAOEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import type { GraphicsProfile } from '../shared/graphicsQuality';
import type { TrackTheme, WeatherPreset } from '../shared/types';
import { resolveWaterAppearance } from '../shared/waterPlacement';
import {
  resolveEnvironmentLighting,
  type EnvironmentLightingProfile,
} from '../shared/weather';
import type { ManagedWaterSurface } from './waterUtils';

export interface RoadWeatherUniforms {
  uWetness: { value: number };
  uPuddleStrength: { value: number };
  uTime: { value: number };
  uSnowCover: { value: number };
}

export interface TrackWeatherBindings {
  theme: TrackTheme;
  oceanMat?: THREE.MeshStandardMaterial | null;
  waters?: ManagedWaterSurface[];
  terrainMat: THREE.MeshStandardMaterial;
  roadMat: THREE.MeshStandardMaterial;
  roadWeatherUniforms: RoadWeatherUniforms;
  boostMat?: THREE.MeshStandardMaterial | null;
  lampBulbMats: THREE.MeshStandardMaterial[];
  cityWindowMats: THREE.MeshStandardMaterial[];
  lightPostPositions: Array<{ x: number; y: number; z: number; rotY: number }>;
  updateBiomeLandmarks?: (dt: number, elapsedSec: number, nightGlowFactor: number) => void;
}

interface ActiveWeatherState {
  skyColor: THREE.Color;
  skyZenithColor: THREE.Color;
  cloudBaseColor: THREE.Color;
  cloudHighlightColor: THREE.Color;
  fogColor: THREE.Color;
  ambientSky: THREE.Color;
  ambientGround: THREE.Color;
  sunColor: THREE.Color;
  terrainColor: THREE.Color;
  roadColor: THREE.Color;
  lampColor: THREE.Color;
  sunDirection: THREE.Vector3;

  cloudCoverage: number;
  cloudDarkness: number;
  cloudSpeed: number;
  sunDiscIntensity: number;
  fogDensity: number;
  hemiIntensity: number;
  sunIntensity: number;
  envMapIntensity: number;
  toneMappingExposure: number;

  roadRoughness: number;
  roadMetalness: number;
  roadWetness: number;
  puddleIntensity: number;
  roadEnvIntensity: number;
  snowCover: number;

  lampIntensity: number;
  headlightIntensity: number;
  floodlightIntensity: number;

  rainIntensity: number;
  snowAmount: number;
  mistAmount: number;
  starAmount: number;
  windX: number;
  windZ: number;

  bloomIntensity: number;
  bloomThreshold: number;
  bloomRadius: number;
  contrast: number;
  brightness: number;
  saturation: number;
  vignetteDarkness: number;
  vignetteOffset: number;
}

const MAX_RAIN = 420;
const MAX_SNOW = 220;
const MAX_BIOME_PARTICLES = 130;
const MAX_SAND = 280;

const FILMIC_CONTRAST_GRADE_FRAGMENT = /* glsl */ `
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 lin = clamp(inputColor.rgb, 0.0, 1.0);
  // Safe perceptual transfer (guards pow(0.0) NaN on strict mobile/ANGLE drivers)
  vec3 s = step(vec3(1e-5), lin) * pow(max(lin, vec3(1e-5)), vec3(1.0 / 2.2));
  s = clamp(s + vec3(uBrightness), 0.0, 1.0);
  // Smooth Hermite S-curve contrast preserves shadow texture (0->0) and highlight rolloff (1->1)
  vec3 sCurve = s * s * (3.0 - 2.0 * s);
  s = mix(s, sCurve, clamp(uContrast, -0.5, 0.85));
  float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
  s = clamp(mix(vec3(lum), s, 1.0 + uSaturation), 0.0, 1.0);
  vec3 outLin = step(vec3(1e-4), s) * pow(max(s, vec3(1e-5)), vec3(2.2));
  outputColor = vec4(outLin, inputColor.a);
}
`;

class FilmicContrastGradeEffect extends Effect {
  private readonly brightnessUniform: THREE.Uniform<number>;
  private readonly contrastUniform: THREE.Uniform<number>;
  private readonly saturationUniform: THREE.Uniform<number>;

  constructor(opts: { brightness?: number; contrast?: number; saturation?: number } = {}) {
    const brightnessUniform = new THREE.Uniform(opts.brightness ?? 0);
    const contrastUniform = new THREE.Uniform(opts.contrast ?? 0.24);
    const saturationUniform = new THREE.Uniform(opts.saturation ?? 0.16);
    super('FilmicContrastGradeEffect', FILMIC_CONTRAST_GRADE_FRAGMENT, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform<number>>([
        ['uBrightness', brightnessUniform],
        ['uContrast', contrastUniform],
        ['uSaturation', saturationUniform],
      ]),
    });
    this.brightnessUniform = brightnessUniform;
    this.contrastUniform = contrastUniform;
    this.saturationUniform = saturationUniform;
  }

  public setParams(brightness: number, contrast: number, saturation: number): void {
    this.brightnessUniform.value = brightness;
    this.contrastUniform.value = contrast;
    this.saturationUniform.value = saturation;
  }
}

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform vec3 uFogColor;
uniform vec3 uCloudBase;
uniform vec3 uCloudHighlight;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uCloudCoverage;
uniform float uCloudDarkness;
uniform float uSunDiscIntensity;
uniform float uStarIntensity;
uniform float uCloudLayers;
uniform float uLightningFlash;
uniform float uTime;

varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbmClouds(vec2 p) {
  float v = 0.0;
  float a = 0.54;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise2(p);
    p = rot * p * 2.04 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

float fbmCloudsDetail(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.62 * noise2(p);
  p = rot * p * 2.04 + vec2(13.1, 7.7);
  v += 0.31 * noise2(p);
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float y = clamp(dir.y, -0.25, 1.0);
  if (y <= -0.02) {
    gl_FragColor = vec4(uFogColor, 1.0);
    return;
  }

  float horizonUp = smoothstep(-0.04, 0.68, y);

  // Atmospheric gradient + deep dramatic zenith transition visible from chase camera
  vec3 sky = mix(uSkyHorizon, uSkyZenith, pow(horizonUp, 0.72));

  // Solar / lunar disc & crisp Mie forward scattering halo (tighter core, less milky glare)
  float sunCos = max(dot(dir, normalize(uSunDir)), 0.0);
  float s2 = sunCos * sunCos;
  float s4 = s2 * s2;
  float s8 = s4 * s4;
  float s32 = s8 * s8 * s8 * s8;
  float mieGlow = s8 * 0.18 + s32 * 0.42;
  float sunDisc = smoothstep(0.9972, 0.9994, sunCos) * 1.35;
  sky += uSunColor * (mieGlow + sunDisc) * uSunDiscIntensity * smoothstep(-0.08, 0.14, y);

  // Night starfield behind upper dome clouds
  if (uStarIntensity > 0.01 && y > 0.04) {
    vec2 starUv = dir.xz / (y + 0.35) * 34.0;
    vec2 cell = floor(starUv);
    vec2 gv = fract(starUv) - 0.5;
    float rnd = hash21(cell);
    if (rnd > 0.955) {
      float d = length(gv - (vec2(rnd, fract(rnd * 37.0)) - 0.5) * 0.65);
      float twinkle = 0.68 + 0.32 * sin(uTime * (2.0 + rnd * 4.0) + rnd * 62.0);
      float starMask = smoothstep(0.11, 0.01, d) * smoothstep(0.05, 0.35, y);
      sky += vec3(0.84, 0.91, 1.0) * starMask * twinkle * uStarIntensity * 1.35;
    }
  }

  // Volumetric-style clouds projected onto upper sky plane (visible right above mountain skyline)
  if (y > 0.005 && uCloudCoverage > 0.02) {
    float invY = 1.0 / max(y + 0.14, 0.14);
    vec2 cloudUv = dir.xz * invY * 0.58;
    vec2 wind = vec2(uTime * 1.0, uTime * 0.42);

    float n1 = fbmClouds(cloudUv + wind);
    float threshold = mix(0.74, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
    float density1 = smoothstep(threshold - 0.12, threshold + 0.26, n1);

    float density = density1;
    float lightSample = n1;
    if (uCloudLayers > 1.5) {
      float n2 = fbmCloudsDetail(cloudUv * 1.85 - wind * 1.35 + vec2(4.2, -2.8));
      float density2 = smoothstep(threshold - 0.05, threshold + 0.30, n2) * 0.68;
      density = clamp(density1 + density2 * (1.0 - density1 * 0.65), 0.0, 1.0);
      lightSample = mix(n1, n2, 0.42);
    }

    // Cloud self-shadow + crisp sun rim lighting + dramatic undersides
    float silverLining = s8 * (1.0 - density * 0.58) * 0.65;
    float shade = clamp(1.0 - lightSample * (0.58 + uCloudDarkness * 0.68), 0.04, 1.0);
    vec3 cloudCol = mix(uCloudBase, uCloudHighlight, shade);
    cloudCol += uSunColor * silverLining * (0.28 + uSunDiscIntensity * 0.42);
    cloudCol += vec3(0.68, 0.80, 1.0) * uLightningFlash * (0.65 + (1.0 - shade) * 0.9);

    float horizonFade = smoothstep(0.01, 0.10, y);
    sky = mix(sky, cloudCol, density * horizonFade * (0.82 + uCloudCoverage * 0.16));
  }

  // Lightning sheet flash in sky dome
  sky += vec3(0.45, 0.58, 0.85) * uLightningFlash * 0.42;

  // Seamless horizon blending into scene fog (kept low so skyline stays razor sharp)
  float fogBlend = 1.0 - smoothstep(-0.01, 0.075, y);
  sky = mix(sky, uFogColor, fogBlend);

  gl_FragColor = vec4(sky, 1.0);
}
`;

function createStateFromProfile(profile: EnvironmentLightingProfile): ActiveWeatherState {
  return {
    skyColor: new THREE.Color(profile.skyColor),
    skyZenithColor: new THREE.Color(profile.skyZenithColor),
    cloudBaseColor: new THREE.Color(profile.cloudBaseColor),
    cloudHighlightColor: new THREE.Color(profile.cloudHighlightColor),
    fogColor: new THREE.Color(profile.fogColor),
    ambientSky: new THREE.Color(profile.ambientSky),
    ambientGround: new THREE.Color(profile.ambientGround),
    sunColor: new THREE.Color(profile.sunColor),
    terrainColor: new THREE.Color(profile.terrainColor),
    roadColor: new THREE.Color(profile.roadColor),
    lampColor: new THREE.Color(profile.lampColor),
    sunDirection: new THREE.Vector3(...profile.sunDirection).normalize(),

    cloudCoverage: profile.cloudCoverage,
    cloudDarkness: profile.cloudDarkness,
    cloudSpeed: profile.cloudSpeed,
    sunDiscIntensity: profile.sunDiscIntensity,
    fogDensity: profile.fogDensity,
    hemiIntensity: profile.hemiIntensity,
    sunIntensity: profile.sunIntensity,
    envMapIntensity: profile.envMapIntensity,
    toneMappingExposure: profile.toneMappingExposure,

    roadRoughness: profile.roadRoughness,
    roadMetalness: profile.roadMetalness,
    roadWetness: profile.roadWetness,
    puddleIntensity: profile.puddleIntensity,
    roadEnvIntensity: profile.roadEnvIntensity,
    snowCover: profile.snowCover,

    lampIntensity: profile.lampIntensity,
    headlightIntensity: profile.headlightIntensity,
    floodlightIntensity: profile.floodlightIntensity,

    rainIntensity: profile.rainIntensity,
    snowAmount: profile.hasSnow ? 1 : 0,
    mistAmount: profile.hasMist ? 1 : 0,
    starAmount: profile.showStars ? 1 : 0,
    windX: profile.precipitationWind[0],
    windZ: profile.precipitationWind[1],

    bloomIntensity: profile.bloomIntensity,
    bloomThreshold: profile.bloomThreshold,
    bloomRadius: profile.bloomRadius,
    contrast: profile.contrast,
    brightness: profile.brightness,
    saturation: profile.saturation,
    vignetteDarkness: profile.vignetteDarkness,
    vignetteOffset: profile.vignetteOffset,
  };
}

export class WeatherController {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;
  private readonly isSoftwareGl: boolean;
  private readonly onLightningStrike?: () => void;

  private targetProfile: EnvironmentLightingProfile;
  private current: ActiveWeatherState;
  private graphicsProfile: GraphicsProfile;

  // Procedural sky dome
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;

  // Instanced rain and snow
  private readonly rainMesh: THREE.InstancedMesh;
  private readonly rainMaterial: THREE.MeshBasicMaterial;
  private readonly rainPositions = new Float32Array(MAX_RAIN * 3);
  private readonly rainSpeeds = new Float32Array(MAX_RAIN);
  private readonly rainScales = new Float32Array(MAX_RAIN);

  private readonly snowMesh: THREE.InstancedMesh;
  private readonly snowMaterial: THREE.MeshBasicMaterial;
  private readonly snowPositions = new Float32Array(MAX_SNOW * 3);
  private readonly snowPhases = new Float32Array(MAX_SNOW);

  // Instanced ambient biome particles (sakura petals, alpine flecks, coastal mist motes, canyon dust, midnight embers)
  private readonly biomeParticleMesh: THREE.InstancedMesh;
  private readonly biomeParticleMaterial: THREE.MeshBasicMaterial;
  private readonly biomePositions = new Float32Array(MAX_BIOME_PARTICLES * 3);
  private readonly biomePhases = new Float32Array(MAX_BIOME_PARTICLES);
  private biomeThemeConfigured: TrackTheme | null = null;
  private biomeElapsedSec = 0;

  // Instanced desert sandstorm gusts
  private readonly sandMesh: THREE.InstancedMesh;
  private readonly sandMaterial: THREE.MeshBasicMaterial;
  private readonly sandPositions = new Float32Array(MAX_SAND * 3);
  private readonly sandSpeeds = new Float32Array(MAX_SAND);
  private readonly sandPhases = new Float32Array(MAX_SAND);
  private activeDesertStormMix = 0;
  private readonly _sandFogColor = new THREE.Color(0xc98a4b);

  // Track material bindings
  private trackBindings: TrackWeatherBindings | null = null;

  // Storm lightning state
  private lightningFlash = 0;
  private nextLightningAt = 0;
  private secondaryFlashTimer = 0;
  private cloudTime = 0;

  // Post-processing composer
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private normalPass: NormalPass | null = null;
  private ssaoEffect: SSAOEffect | null = null;
  private bloomEffect: BloomEffect | null = null;
  private filmicGradeEffect: FilmicContrastGradeEffect | null = null;
  private vignetteEffect: VignetteEffect | null = null;
  private toneMappingEffect: ToneMappingEffect | null = null;
  private effectPass: EffectPass | null = null;
  private composerEnabled = false;
  private composerFailed = false;
  private composerSizeW = 0;
  private composerSizeH = 0;
  private builtBloom = false;
  private builtSsao = false;

  // Reusable zero-GC scratch objects
  private readonly _dummy = new THREE.Object3D();
  private readonly _targetColor = new THREE.Color();
  private readonly _waterSunColor = new THREE.Color();
  private readonly _waterBodyColor = new THREE.Color(0x0b789e);
  private _waterDistortion = 1.65;
  private _waterStateInitialized = false;
  private _lastShadowTargetX = Number.NaN;
  private _lastShadowTargetZ = Number.NaN;
  private readonly _targetSunDir = new THREE.Vector3();
  private readonly _flashWhite = new THREE.Color(0xdbeafe);

  constructor(opts: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    hemiLight: THREE.HemisphereLight;
    keyLight: THREE.DirectionalLight;
    initialTheme: TrackTheme;
    initialWeather: WeatherPreset;
    graphicsProfile: GraphicsProfile;
    isSoftwareGl: boolean;
    onLightningStrike?: () => void;
  }) {
    this.renderer = opts.renderer;
    this.scene = opts.scene;
    this.camera = opts.camera;
    this.hemiLight = opts.hemiLight;
    this.keyLight = opts.keyLight;
    this.graphicsProfile = opts.graphicsProfile;
    this.isSoftwareGl = opts.isSoftwareGl;
    this.onLightningStrike = opts.onLightningStrike;

    this.targetProfile = resolveEnvironmentLighting(opts.initialTheme, opts.initialWeather);
    this.current = createStateFromProfile(this.targetProfile);

    // Unified FogExp2: never swap fog type across weather switches -> zero shader recompilations
    this.fog = new THREE.FogExp2(this.targetProfile.fogColor, this.targetProfile.fogDensity);
    this.scene.fog = this.fog;

    // 1. Procedural Sky Dome
    this.skyMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uSkyHorizon: { value: this.current.skyColor.clone() },
        uSkyZenith: { value: this.current.skyZenithColor.clone() },
        uFogColor: { value: this.current.fogColor.clone() },
        uCloudBase: { value: this.current.cloudBaseColor.clone() },
        uCloudHighlight: { value: this.current.cloudHighlightColor.clone() },
        uSunColor: { value: this.current.sunColor.clone() },
        uSunDir: { value: this.current.sunDirection.clone() },
        uCloudCoverage: { value: this.current.cloudCoverage },
        uCloudDarkness: { value: this.current.cloudDarkness },
        uSunDiscIntensity: { value: this.current.sunDiscIntensity },
        uStarIntensity: { value: this.current.starAmount },
        uCloudLayers: { value: this.graphicsProfile.cloudLayers },
        uLightningFlash: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 20), this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -100;
    this.skyMesh.name = 'procedural-weather-sky';
    this.scene.add(this.skyMesh);

    // 2. Instanced Rain Streaks
    const rainGeo = new THREE.BoxGeometry(0.032, 1.45, 0.032);
    this.rainMaterial = new THREE.MeshBasicMaterial({
      color: 0xcbe4ff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.rainMesh = new THREE.InstancedMesh(rainGeo, this.rainMaterial, MAX_RAIN);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.visible = false;
    this.rainMesh.renderOrder = 4;
    for (let i = 0; i < MAX_RAIN; i++) {
      this.rainPositions[i * 3] = (Math.random() - 0.5) * 84;
      this.rainPositions[i * 3 + 1] = Math.random() * 22;
      this.rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 84;
      this.rainSpeeds[i] = 26 + Math.random() * 14;
      this.rainScales[i] = 0.75 + Math.random() * 0.65;
    }
    this.scene.add(this.rainMesh);

    // 4. Instanced Snowflakes
    const snowGeo = new THREE.BoxGeometry(0.11, 0.11, 0.04);
    this.snowMaterial = new THREE.MeshBasicMaterial({
      color: 0xf1f7ff,
      transparent: true,
      opacity: 0.76,
      depthWrite: false,
    });
    this.snowMesh = new THREE.InstancedMesh(snowGeo, this.snowMaterial, MAX_SNOW);
    this.snowMesh.frustumCulled = false;
    this.snowMesh.visible = false;
    this.snowMesh.renderOrder = 4;
    for (let i = 0; i < MAX_SNOW; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 76;
      this.snowPositions[i * 3 + 1] = Math.random() * 20;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 76;
      this.snowPhases[i] = Math.random() * Math.PI * 2;
    }
    this.scene.add(this.snowMesh);

    // 5. Instanced Ambient Biome Particles (0 GC, scaled by graphicsProfile.particleCount)
    const biomeGeo = new THREE.PlaneGeometry(0.18, 0.14);
    this.biomeParticleMaterial = new THREE.MeshBasicMaterial({
      color: 0xf9a8d4,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.biomeParticleMesh = new THREE.InstancedMesh(biomeGeo, this.biomeParticleMaterial, MAX_BIOME_PARTICLES);
    this.biomeParticleMesh.frustumCulled = false;
    this.biomeParticleMesh.visible = false;
    this.biomeParticleMesh.renderOrder = 4;
    for (let i = 0; i < MAX_BIOME_PARTICLES; i++) {
      this.biomePositions[i * 3] = (Math.random() - 0.5) * 68;
      this.biomePositions[i * 3 + 1] = 0.6 + Math.random() * 14;
      this.biomePositions[i * 3 + 2] = (Math.random() - 0.5) * 68;
      this.biomePhases[i] = Math.random() * Math.PI * 2;
    }
    this.scene.add(this.biomeParticleMesh);

    // 6. Instanced Desert Sandstorm Streaks (horizontal blowing sand waves)
    const sandGeo = new THREE.BoxGeometry(0.45, 0.08, 0.14);
    this.sandMaterial = new THREE.MeshBasicMaterial({
      color: 0xe6b478,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    this.sandMesh = new THREE.InstancedMesh(sandGeo, this.sandMaterial, MAX_SAND);
    this.sandMesh.frustumCulled = false;
    this.sandMesh.visible = false;
    this.sandMesh.renderOrder = 5;
    for (let i = 0; i < MAX_SAND; i++) {
      this.sandPositions[i * 3] = (Math.random() - 0.5) * 86;
      this.sandPositions[i * 3 + 1] = 0.2 + Math.random() * 6.5;
      this.sandPositions[i * 3 + 2] = (Math.random() - 0.5) * 86;
      this.sandSpeeds[i] = 26 + Math.random() * 14;
      this.sandPhases[i] = Math.random() * Math.PI * 2;
    }
    this.scene.add(this.sandMesh);

    this.applyLightsAndAtmosphere();
  }

  public setWeather(theme: TrackTheme, weather: WeatherPreset, snap = false): void {
    this.targetProfile = resolveEnvironmentLighting(theme, weather);
    if (snap) {
      this.current = createStateFromProfile(this.targetProfile);
      this.lightningFlash = 0;
      this.secondaryFlashTimer = 0;
      this.applyLightsAndAtmosphere();
      this.applyTrackMaterials(0);
    }
    if (this.targetProfile.hasLightning && this.nextLightningAt === 0) {
      const interval = this.targetProfile.weather === 'storm' ? 4500 : 8500;
      this.nextLightningAt = performance.now() + 1800 + Math.random() * interval;
    } else if (!this.targetProfile.hasLightning) {
      this.nextLightningAt = 0;
      this.lightningFlash = 0;
    }
  }

  public attachTrack(bindings: TrackWeatherBindings | null): void {
    this.trackBindings = bindings;
    this.applyTrackMaterials(0);
  }

  public setGraphicsProfile(profile: GraphicsProfile, width: number, height: number): void {
    // Only engage EffectComposer when Bloom or SSAO is actually active; direct render uses native hardware MSAA + ACESFilmicToneMapping
    const useComposer =
      !this.isSoftwareGl &&
      profile.postProcessing &&
      (profile.bloom || profile.ssao) &&
      !this.composerFailed;

    const needsRebuild =
      useComposer !== this.composerEnabled ||
      profile.bloom !== this.builtBloom ||
      profile.ssao !== this.builtSsao;

    this.graphicsProfile = profile;
    this.skyMaterial.uniforms.uCloudLayers.value = profile.cloudLayers;

    if (useComposer) {
      if (needsRebuild || !this.composer) {
        this.rebuildComposer(width, height);
      } else {
        this.resize(width, height);
      }
    } else {
      this.disposeComposer();
      this.composerEnabled = false;
    }
  }

  public resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (this.composer && (w !== this.composerSizeW || h !== this.composerSizeH)) {
      this.composerSizeW = w;
      this.composerSizeH = h;
      this.composer.setSize(w, h);
    }
  }

  public onContextRestored(width: number, height: number): void {
    this.composerFailed = false;
    if (!this.isSoftwareGl && this.graphicsProfile.postProcessing && (this.graphicsProfile.bloom || this.graphicsProfile.ssao)) {
      this.rebuildComposer(width, height);
    }
  }

  private rebuildComposer(width: number, height: number): void {
    this.disposeComposer();
    if (
      this.isSoftwareGl ||
      !this.graphicsProfile.postProcessing ||
      (!this.graphicsProfile.bloom && !this.graphicsProfile.ssao) ||
      this.composerFailed
    ) {
      this.composerEnabled = false;
      return;
    }

    try {
      const w = Math.max(1, Math.floor(width));
      const h = Math.max(1, Math.floor(height));
      const composer = new EffectComposer(this.renderer, {
        depthBuffer: true,
        multisampling: 0,
        frameBufferType: THREE.HalfFloatType,
      });

      const renderPass = new RenderPass(this.scene, this.camera);
      composer.addPass(renderPass);

      const effects: Array<
        | SSAOEffect
        | BloomEffect
        | FilmicContrastGradeEffect
        | VignetteEffect
        | ToneMappingEffect
      > = [];

      let normalPass: NormalPass | null = null;
      let ssaoEffect: SSAOEffect | null = null;
      if (this.graphicsProfile.ssao) {
        normalPass = new NormalPass(this.scene, this.camera, { resolutionScale: 0.35 });
        composer.addPass(normalPass);
        ssaoEffect = new SSAOEffect(this.camera, normalPass.texture, {
          blendFunction: BlendFunction.MULTIPLY,
          distanceScaling: true,
          depthAwareUpsampling: true,
          samples: 6,
          rings: 3,
          radius: 0.16,
          intensity: 0.78,
          bias: 0.04,
          luminanceInfluence: 0.78,
          resolutionScale: 0.35,
        });
        effects.push(ssaoEffect);
      }

      let bloomEffect: BloomEffect | null = null;
      if (this.graphicsProfile.bloom) {
        bloomEffect = new BloomEffect({
          mipmapBlur: true,
          luminanceThreshold: this.current.bloomThreshold,
          luminanceSmoothing: 0.2,
          intensity: this.current.bloomIntensity,
          radius: this.current.bloomRadius,
          levels: this.graphicsProfile.ssao ? 4 : 3,
          resolutionScale: 0.5,
        });
        effects.push(bloomEffect);
      }

      const toneMappingEffect = new ToneMappingEffect({
        mode: ToneMappingMode.ACES_FILMIC,
      });
      const filmicGradeEffect = new FilmicContrastGradeEffect({
        brightness: this.current.brightness,
        contrast: this.current.contrast,
        saturation: this.current.saturation,
      });
      const vignetteEffect = new VignetteEffect({
        eskil: false,
        offset: this.current.vignetteOffset,
        darkness: this.current.vignetteDarkness,
      });

      // ACES Filmic maps linear HDR into [0, 1], then FilmicContrastGradeEffect applies
      // NaN-free perceptual S-curve contrast and saturation without crushing or inverting shadows.
      effects.push(toneMappingEffect, filmicGradeEffect, vignetteEffect);

      const effectPass = new EffectPass(this.camera, ...effects);
      composer.addPass(effectPass);
      composer.setSize(w, h);

      this.composer = composer;
      this.renderPass = renderPass;
      this.normalPass = normalPass;
      this.ssaoEffect = ssaoEffect;
      this.bloomEffect = bloomEffect;
      this.filmicGradeEffect = filmicGradeEffect;
      this.vignetteEffect = vignetteEffect;
      this.toneMappingEffect = toneMappingEffect;
      this.effectPass = effectPass;
      this.composerSizeW = w;
      this.composerSizeH = h;
      this.builtBloom = this.graphicsProfile.bloom;
      this.builtSsao = this.graphicsProfile.ssao;
      this.composerEnabled = true;
    } catch (err) {
      console.warn('WeatherController post-processing disabled; falling back to direct render:', err);
      this.disposeComposer();
      this.composerFailed = true;
      this.composerEnabled = false;
    }
  }

  private disposeComposer(): void {
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    this.renderPass = null;
    this.normalPass = null;
    this.ssaoEffect = null;
    this.bloomEffect = null;
    this.filmicGradeEffect = null;
    this.vignetteEffect = null;
    this.toneMappingEffect = null;
    this.effectPass = null;
    this.composerEnabled = false;
  }

  public update(opts: {
    dt: number;
    nowMs: number;
    isGarage: boolean;
    cameraPos: THREE.Vector3;
    playerPos: THREE.Vector3;
    desertStormMix?: number;
    activeBiome?: TrackTheme;
  }): void {
    const dt = Math.min(Math.max(opts.dt, 0.001), 0.1);
    const alpha = 1 - Math.exp(-dt * 2.8);
    const tgt = this.targetProfile;
    const c = this.current;

    // 1. Exponentially blend atmospheric colors & lighting values (no allocations)
    this.lerpColorHex(c.skyColor, tgt.skyColor, alpha);
    this.lerpColorHex(c.skyZenithColor, tgt.skyZenithColor, alpha);
    this.lerpColorHex(c.cloudBaseColor, tgt.cloudBaseColor, alpha);
    this.lerpColorHex(c.cloudHighlightColor, tgt.cloudHighlightColor, alpha);
    this.lerpColorHex(c.fogColor, tgt.fogColor, alpha);
    this.lerpColorHex(c.ambientSky, tgt.ambientSky, alpha);
    this.lerpColorHex(c.ambientGround, tgt.ambientGround, alpha);
    this.lerpColorHex(c.sunColor, tgt.sunColor, alpha);
    this.lerpColorHex(c.terrainColor, tgt.terrainColor, alpha);
    this.lerpColorHex(c.roadColor, tgt.roadColor, alpha);
    this.lerpColorHex(c.lampColor, tgt.lampColor, alpha);

    this._targetSunDir.set(tgt.sunDirection[0], tgt.sunDirection[1], tgt.sunDirection[2]).normalize();
    c.sunDirection.lerp(this._targetSunDir, alpha).normalize();

    c.cloudCoverage += (tgt.cloudCoverage - c.cloudCoverage) * alpha;
    c.cloudDarkness += (tgt.cloudDarkness - c.cloudDarkness) * alpha;
    c.cloudSpeed += (tgt.cloudSpeed - c.cloudSpeed) * alpha;
    c.sunDiscIntensity += (tgt.sunDiscIntensity - c.sunDiscIntensity) * alpha;
    c.fogDensity += (tgt.fogDensity - c.fogDensity) * alpha;
    c.hemiIntensity += (tgt.hemiIntensity - c.hemiIntensity) * alpha;
    c.sunIntensity += (tgt.sunIntensity - c.sunIntensity) * alpha;
    c.envMapIntensity += (tgt.envMapIntensity - c.envMapIntensity) * alpha;
    c.toneMappingExposure += (tgt.toneMappingExposure - c.toneMappingExposure) * alpha;

    c.roadRoughness += (tgt.roadRoughness - c.roadRoughness) * alpha;
    c.roadMetalness += (tgt.roadMetalness - c.roadMetalness) * alpha;
    c.roadWetness += (tgt.roadWetness - c.roadWetness) * alpha;
    c.puddleIntensity += (tgt.puddleIntensity - c.puddleIntensity) * alpha;
    c.roadEnvIntensity += (tgt.roadEnvIntensity - c.roadEnvIntensity) * alpha;
    c.snowCover += (tgt.snowCover - c.snowCover) * alpha;

    c.lampIntensity += (tgt.lampIntensity - c.lampIntensity) * alpha;
    c.headlightIntensity += (tgt.headlightIntensity - c.headlightIntensity) * alpha;
    c.floodlightIntensity += (tgt.floodlightIntensity - c.floodlightIntensity) * alpha;

    c.rainIntensity += (tgt.rainIntensity - c.rainIntensity) * alpha;
    c.snowAmount += ((tgt.hasSnow ? 1 : 0) - c.snowAmount) * alpha;
    c.mistAmount += ((tgt.hasMist ? 1 : 0) - c.mistAmount) * alpha;
    c.starAmount += ((tgt.showStars ? 1 : 0) - c.starAmount) * alpha;
    c.windX += (tgt.precipitationWind[0] - c.windX) * alpha;
    c.windZ += (tgt.precipitationWind[1] - c.windZ) * alpha;

    c.bloomIntensity += (tgt.bloomIntensity - c.bloomIntensity) * alpha;
    c.bloomThreshold += (tgt.bloomThreshold - c.bloomThreshold) * alpha;
    c.bloomRadius += (tgt.bloomRadius - c.bloomRadius) * alpha;
    c.contrast += (tgt.contrast - c.contrast) * alpha;
    c.brightness += (tgt.brightness - c.brightness) * alpha;
    c.saturation += (tgt.saturation - c.saturation) * alpha;
    c.vignetteDarkness += (tgt.vignetteDarkness - c.vignetteDarkness) * alpha;
    c.vignetteOffset += (tgt.vignetteOffset - c.vignetteOffset) * alpha;

    this.cloudTime += dt * c.cloudSpeed;
    this.biomeElapsedSec += dt;

    // 2. Garage hides sky/weather particles & uses clean studio showcase fog
    const showRaceEnv = !opts.isGarage;
    this.skyMesh.visible = showRaceEnv;
    if (!showRaceEnv) {
      this.scene.fog = null;
      this.rainMesh.visible = false;
      this.snowMesh.visible = false;
      this.biomeParticleMesh.visible = false;
      this.sandMesh.visible = false;
      return;
    }
    this.scene.fog = this.fog;
    this.activeDesertStormMix = Math.max(0, Math.min(1, opts.desertStormMix ?? 0));

    // 3. Storm Lightning Envelope (double-flash + optional audio trigger)
    if (tgt.hasLightning && !this.isSoftwareGl) {
      if (this.nextLightningAt > 0 && opts.nowMs >= this.nextLightningAt) {
        this.lightningFlash = tgt.weather === 'storm' ? 1.0 : 0.72;
        this.secondaryFlashTimer = 0.14;
        const minWait = tgt.weather === 'storm' ? 4200 : 8200;
        const randSpan = tgt.weather === 'storm' ? 6800 : 9500;
        this.nextLightningAt = opts.nowMs + minWait + Math.random() * randSpan;
        this.onLightningStrike?.();
      }
      if (this.secondaryFlashTimer > 0) {
        this.secondaryFlashTimer -= dt;
        if (this.secondaryFlashTimer <= 0) {
          this.lightningFlash = Math.max(this.lightningFlash, tgt.weather === 'storm' ? 0.85 : 0.55);
        }
      }
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 4.4);
    } else {
      this.lightningFlash = 0;
    }

    // 4. Center procedural sky dome around camera
    this.skyMesh.position.copy(opts.cameraPos);
    this.applyLightsAndAtmosphere();

    if (this.activeDesertStormMix > 0.01) {
      this._sandFogColor.setHex(
        this.targetProfile.weather === 'night' ? 0x5c422c : 0xc98a4b,
      );
      this.fog.color.lerp(this._sandFogColor, this.activeDesertStormMix * 0.72);
      this.fog.density += this.activeDesertStormMix * 0.0024;
      this.scene.background = this.fog.color;
    }

    // 5. Follow keyLight shadow frustum around player car with 0.5m texel snapping (reduces shadow shimmer & updates)
    const snapX = Math.round(opts.playerPos.x * 2) * 0.5;
    const snapZ = Math.round(opts.playerPos.z * 2) * 0.5;
    if (snapX !== this._lastShadowTargetX || snapZ !== this._lastShadowTargetZ || !this.keyLight.castShadow) {
      this._lastShadowTargetX = snapX;
      this._lastShadowTargetZ = snapZ;
      this.keyLight.position.set(
        snapX + c.sunDirection.x * 85,
        Math.max(18, c.sunDirection.y * 92),
        snapZ + c.sunDirection.z * 85,
      );
      this.keyLight.target.position.set(snapX, opts.playerPos.y, snapZ);
      this.keyLight.target.updateMatrixWorld();
    } else {
      this.keyLight.position.set(
        snapX + c.sunDirection.x * 85,
        Math.max(18, c.sunDirection.y * 92),
        snapZ + c.sunDirection.z * 85,
      );
    }

    // 6. Track materials, water shaders, & animated biome landmarks
    this.applyTrackMaterials(dt);
    this.trackBindings?.updateBiomeLandmarks?.(
      dt,
      this.biomeElapsedSec,
      Math.max(c.lampIntensity, c.floodlightIntensity),
    );

    // 7. Precipitation, Flowing Desert Sandstorm & Ambient Biome Particles
    this.updateRain(dt, opts.cameraPos);
    this.updateSnow(dt, opts.cameraPos);
    this.updateSandstorm(dt, opts.cameraPos, this.activeDesertStormMix);
    this.updateBiomeParticles(dt, opts.cameraPos, opts.activeBiome);

    // 8. Update post-processing uniforms
    this.syncPostProcessingUniforms();
  }

  private lerpColorHex(target: THREE.Color, destHex: number, alpha: number): void {
    this._targetColor.setHex(destHex);
    target.lerp(this._targetColor, alpha);
  }

  private applyLightsAndAtmosphere(): void {
    const c = this.current;
    const flash = this.lightningFlash;

    // Sky uniforms
    const u = this.skyMaterial.uniforms;
    (u.uSkyHorizon.value as THREE.Color).copy(c.skyColor);
    (u.uSkyZenith.value as THREE.Color).copy(c.skyZenithColor);
    (u.uFogColor.value as THREE.Color).copy(c.fogColor);
    (u.uCloudBase.value as THREE.Color).copy(c.cloudBaseColor);
    (u.uCloudHighlight.value as THREE.Color).copy(c.cloudHighlightColor);
    (u.uSunColor.value as THREE.Color).copy(c.sunColor);
    (u.uSunDir.value as THREE.Vector3).copy(c.sunDirection);
    u.uCloudCoverage.value = c.cloudCoverage;
    u.uCloudDarkness.value = c.cloudDarkness;
    u.uSunDiscIntensity.value = c.sunDiscIntensity;
    u.uStarIntensity.value = c.starAmount;
    u.uLightningFlash.value = flash;
    u.uTime.value = this.cloudTime;

    // Fog + clear background
    this.fog.color.copy(c.fogColor).lerp(this._flashWhite, flash * 0.25);
    this.fog.density = c.fogDensity;
    this.scene.background = this.fog.color;

    // Hemi + Key directional lights
    this.hemiLight.color.copy(c.ambientSky).lerp(this._flashWhite, flash * 0.35);
    this.hemiLight.groundColor.copy(c.ambientGround);
    this.hemiLight.intensity = c.hemiIntensity + flash * 0.9;

    this.keyLight.color.copy(c.sunColor).lerp(this._flashWhite, flash * 0.65);
    this.keyLight.intensity = c.sunIntensity + flash * 2.8;

    this.scene.environmentIntensity = c.envMapIntensity + flash * 0.25;
    this.renderer.toneMappingExposure = c.toneMappingExposure + flash * 0.14;
  }

  private applyTrackMaterials(dt: number): void {
    const c = this.current;
    const bindings = this.trackBindings;
    if (!bindings) {
      return;
    }

    bindings.terrainMat.color.copy(c.terrainColor);
    if (bindings.waters && bindings.waters.length > 0) {
      const appearance = resolveWaterAppearance(bindings.theme, this.targetProfile.weather);
      const blendAlpha = dt <= 0 || !this._waterStateInitialized ? 1 : 1 - Math.exp(-dt * 2.8);
      this._targetColor.setHex(appearance.waterColorHex);
      if (blendAlpha >= 1) {
        this._waterBodyColor.copy(this._targetColor);
        this._waterDistortion = appearance.distortionScale;
      } else {
        this._waterBodyColor.lerp(this._targetColor, blendAlpha);
        this._waterDistortion += (appearance.distortionScale - this._waterDistortion) * blendAlpha;
      }
      this._waterStateInitialized = true;
      this._waterSunColor.copy(c.sunColor).lerp(this._flashWhite, this.lightningFlash * 0.65);

      for (let i = 0; i < bindings.waters.length; i++) {
        const water = bindings.waters[i];
        water.update({
          dt,
          waveSpeed: appearance.waveSpeed,
          sunDirection: c.sunDirection,
          sunColor: this._waterSunColor,
          waterColor: this._waterBodyColor,
          skyHorizonColor: c.skyColor,
          skyZenithColor: c.skyZenithColor,
          fogColor: this.fog.color,
          fogDensity: this.fog.density,
          distortionScale: this._waterDistortion,
          rippleSize: appearance.rippleSize,
        });
      }
    }
    if (bindings.oceanMat) {
      const w = this.targetProfile.weather;
      const targetHex =
        w === 'storm'
          ? 0x162d3d
          : w === 'rainy'
            ? 0x22465c
            : w === 'night'
              ? 0x0b2038
              : w === 'sunset'
                ? 0x354d6e
                : w === 'cloudy'
                  ? 0x1e4d6b
                  : w === 'foggy'
                    ? 0x3b637a
                    : w === 'snowy'
                      ? 0x4c7c99
                      : 0x0b7aa3;
      this._targetColor.setHex(targetHex);
      if (dt <= 0) bindings.oceanMat.color.copy(this._targetColor);
      else bindings.oceanMat.color.lerp(this._targetColor, 1 - Math.exp(-dt * 2.8));
      bindings.oceanMat.roughness = w === 'storm' || w === 'rainy' ? 0.26 : 0.14;
    }

    // Asphalt PBR + shader uniforms
    bindings.roadMat.color.copy(c.roadColor);
    bindings.roadMat.roughness = c.roadRoughness;
    bindings.roadMat.metalness = c.roadMetalness;
    bindings.roadMat.envMapIntensity = c.roadEnvIntensity;
    bindings.roadMat.bumpScale = c.roadWetness > 0.65 ? 0.018 : 0.034;

    const rw = bindings.roadWeatherUniforms;
    rw.uWetness.value = c.roadWetness;
    rw.uPuddleStrength.value = c.puddleIntensity;
    rw.uSnowCover.value = c.snowCover;
    rw.uTime.value += dt > 0 ? dt : 0;

    // Track lamps & midnight skyline windows
    for (let i = 0; i < bindings.lampBulbMats.length; i++) {
      const m = bindings.lampBulbMats[i];
      m.emissive.copy(c.lampColor);
      m.emissiveIntensity = 0.25 + c.lampIntensity * 2.2;
    }
    const cityWindowGlow = 0.28 + Math.max(c.lampIntensity, c.floodlightIntensity) * 0.65;
    for (let i = 0; i < bindings.cityWindowMats.length; i++) {
      bindings.cityWindowMats[i].emissiveIntensity = cityWindowGlow;
    }
    if (bindings.boostMat) {
      bindings.boostMat.emissiveIntensity = 1.05 + c.floodlightIntensity * 0.35;
    }
  }

  private updateRain(dt: number, cameraPos: THREE.Vector3): void {
    const intensity = this.current.rainIntensity;
    if (intensity < 0.04) {
      this.rainMesh.visible = false;
      return;
    }

    const activeCount = Math.max(
      24,
      Math.min(MAX_RAIN, Math.round(this.graphicsProfile.rainCount * Math.min(1, intensity * 1.1))),
    );
    this.rainMesh.visible = true;
    this.rainMesh.count = activeCount;
    this.rainMaterial.opacity = Math.min(0.55, 0.2 + intensity * 0.32);

    const windX = this.current.windX;
    const windZ = this.current.windZ;
    const tiltZ = -windX * 0.032;
    const tiltX = windZ * 0.032;
    const streakLen = 0.8 + intensity * 0.65;

    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      this.rainPositions[idx] += windX * dt;
      this.rainPositions[idx + 1] -= this.rainSpeeds[i] * (0.85 + intensity * 0.35) * dt;
      this.rainPositions[idx + 2] += windZ * dt;

      if (this.rainPositions[idx + 1] < -2) {
        this.rainPositions[idx] = (Math.random() - 0.5) * 84;
        this.rainPositions[idx + 1] = 20 + Math.random() * 4;
        this.rainPositions[idx + 2] = (Math.random() - 0.5) * 84;
      }
      if (this.rainPositions[idx] < -42) this.rainPositions[idx] += 84;
      else if (this.rainPositions[idx] > 42) this.rainPositions[idx] -= 84;
      if (this.rainPositions[idx + 2] < -42) this.rainPositions[idx + 2] += 84;
      else if (this.rainPositions[idx + 2] > 42) this.rainPositions[idx + 2] -= 84;

      this._dummy.position.set(
        cameraPos.x + this.rainPositions[idx],
        Math.max(0.4, this.rainPositions[idx + 1]),
        cameraPos.z + this.rainPositions[idx + 2],
      );
      this._dummy.rotation.set(tiltX, 0, tiltZ);
      this._dummy.scale.set(1, this.rainScales[i] * streakLen, 1);
      this._dummy.updateMatrix();
      this.rainMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.rainMesh.instanceMatrix.needsUpdate = true;
  }

  private updateSnow(dt: number, cameraPos: THREE.Vector3): void {
    const amount = this.current.snowAmount;
    if (amount < 0.04) {
      this.snowMesh.visible = false;
      return;
    }

    const activeCount = Math.max(
      36,
      Math.min(MAX_SNOW, Math.round(this.graphicsProfile.particleCount * 1.15 * amount)),
    );
    this.snowMesh.visible = true;
    this.snowMesh.count = activeCount;
    this.snowMaterial.opacity = Math.min(0.85, amount * 0.78);

    const windX = this.current.windX;
    const windZ = this.current.windZ;
    const nowSec = this.cloudTime * 45;

    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      const phase = this.snowPhases[i];
      this.snowPositions[idx] += (windX * 0.65 + Math.sin(nowSec + phase) * 1.4) * dt;
      this.snowPositions[idx + 1] -= (3.8 + (i % 5) * 0.55) * dt;
      this.snowPositions[idx + 2] += (windZ * 0.65 + Math.cos(nowSec + phase * 1.3) * 1.1) * dt;

      if (this.snowPositions[idx + 1] < -1.5) {
        this.snowPositions[idx] = (Math.random() - 0.5) * 76;
        this.snowPositions[idx + 1] = 18 + Math.random() * 4;
        this.snowPositions[idx + 2] = (Math.random() - 0.5) * 76;
      }
      if (this.snowPositions[idx] < -38) this.snowPositions[idx] += 76;
      else if (this.snowPositions[idx] > 38) this.snowPositions[idx] -= 76;
      if (this.snowPositions[idx + 2] < -38) this.snowPositions[idx + 2] += 76;
      else if (this.snowPositions[idx + 2] > 38) this.snowPositions[idx + 2] -= 76;

      this._dummy.position.set(
        cameraPos.x + this.snowPositions[idx],
        Math.max(0.25, this.snowPositions[idx + 1]),
        cameraPos.z + this.snowPositions[idx + 2],
      );
      this._dummy.rotation.set(nowSec + phase, phase, nowSec * 0.7);
      const s = 0.75 + (i % 4) * 0.25;
      this._dummy.scale.set(s, s, s);
      this._dummy.updateMatrix();
      this.snowMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.snowMesh.instanceMatrix.needsUpdate = true;
  }

  private updateSandstorm(dt: number, cameraPos: THREE.Vector3, mix: number): void {
    if (mix < 0.04) {
      this.sandMesh.visible = false;
      return;
    }

    const activeCount = Math.max(
      40,
      Math.min(MAX_SAND, Math.round(MAX_SAND * Math.min(1, mix * 1.15))),
    );
    this.sandMesh.visible = true;
    this.sandMesh.count = activeCount;
    this.sandMaterial.opacity = Math.min(0.62, mix * 0.58);
    this.sandMaterial.color.setHex(
      this.targetProfile.weather === 'night' ? 0x8f6b47 : 0xe6b478,
    );

    const t = this.biomeElapsedSec;
    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      const phase = this.sandPhases[i];
      const spd = this.sandSpeeds[i] * (0.75 + mix * 0.55);
      this.sandPositions[idx] += spd * dt;
      this.sandPositions[idx + 1] += Math.sin(t * 3.8 + phase) * 1.6 * dt;
      this.sandPositions[idx + 2] += (spd * 0.34 + Math.cos(t * 2.4 + phase) * 3.5) * dt;

      if (this.sandPositions[idx] > 43) this.sandPositions[idx] -= 86;
      if (this.sandPositions[idx + 2] > 43) this.sandPositions[idx + 2] -= 86;
      if (this.sandPositions[idx + 1] < 0.15 || this.sandPositions[idx + 1] > 7.2) {
        this.sandPositions[idx + 1] = 0.25 + ((i * 0.37) % 6.2);
      }

      this._dummy.position.set(
        cameraPos.x + this.sandPositions[idx],
        Math.max(0.25, cameraPos.y - 3.0 + this.sandPositions[idx + 1]),
        cameraPos.z + this.sandPositions[idx + 2],
      );
      this._dummy.rotation.set(0, -0.32, Math.sin(t * 4 + phase) * 0.15);
      const streak = 0.9 + (i % 5) * 0.32;
      this._dummy.scale.set(streak * (1.0 + mix * 0.65), 0.7 + (i % 3) * 0.25, 1);
      this._dummy.updateMatrix();
      this.sandMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.sandMesh.instanceMatrix.needsUpdate = true;
  }

  private updateBiomeParticles(
    dt: number,
    cameraPos: THREE.Vector3,
    activeBiomeOverride?: TrackTheme,
  ): void {
    const theme = activeBiomeOverride ?? this.trackBindings?.theme;
    if (!theme) {
      this.biomeParticleMesh.visible = false;
      return;
    }

    // Reduce decorative biome motes during heavy storm/blizzard so rain/snow stay legible
    if (this.current.rainIntensity > 0.72 || this.current.snowAmount > 0.75) {
      this.biomeParticleMesh.visible = false;
      return;
    }

    if (this.biomeThemeConfigured !== theme) {
      this.biomeThemeConfigured = theme;
      if (theme === 'sakura') {
        this.biomeParticleMaterial.color.setHex(0xffb8d9);
        this.biomeParticleMaterial.opacity = 0.9;
      } else if (theme === 'sunset') {
        this.biomeParticleMaterial.color.setHex(0xfdba74);
        this.biomeParticleMaterial.opacity = 0.55;
      } else if (theme === 'coastal') {
        this.biomeParticleMaterial.color.setHex(0xe0f2fe);
        this.biomeParticleMaterial.opacity = 0.5;
      } else if (theme === 'midnight') {
        this.biomeParticleMaterial.color.setHex(0x7dd3fc);
        this.biomeParticleMaterial.opacity = 0.55;
      } else {
        // alpine
        this.biomeParticleMaterial.color.setHex(0xd9f99d);
        this.biomeParticleMaterial.opacity = 0.55;
      }
    }

    const baseRatio = theme === 'sakura' ? 0.92 : 0.45;
    const activeCount = Math.max(
      14,
      Math.min(MAX_BIOME_PARTICLES, Math.round(this.graphicsProfile.particleCount * baseRatio)),
    );
    this.biomeParticleMesh.visible = true;
    this.biomeParticleMesh.count = activeCount;

    const nowSec = this.biomeElapsedSec;
    const fallRate = theme === 'sakura' ? 1.55 : theme === 'alpine' ? 1.35 : 0.55;
    const driftSpeed = theme === 'coastal' ? 3.2 : theme === 'sakura' ? 2.1 : 1.5;

    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      const phase = this.biomePhases[i];
      this.biomePositions[idx] += (driftSpeed + Math.sin(nowSec * 1.1 + phase) * 1.2) * dt;
      this.biomePositions[idx + 1] -= fallRate * (0.7 + (i % 4) * 0.2) * dt;
      this.biomePositions[idx + 2] += (Math.cos(nowSec * 0.9 + phase * 1.2) * 1.3) * dt;

      if (this.biomePositions[idx + 1] < 0.3) {
        this.biomePositions[idx] = (Math.random() - 0.5) * 68;
        this.biomePositions[idx + 1] = 12 + Math.random() * 4;
        this.biomePositions[idx + 2] = (Math.random() - 0.5) * 68;
      }
      if (this.biomePositions[idx] < -34) this.biomePositions[idx] += 68;
      else if (this.biomePositions[idx] > 34) this.biomePositions[idx] -= 68;
      if (this.biomePositions[idx + 2] < -34) this.biomePositions[idx + 2] += 68;
      else if (this.biomePositions[idx + 2] > 34) this.biomePositions[idx + 2] -= 68;

      this._dummy.position.set(
        cameraPos.x + this.biomePositions[idx],
        this.biomePositions[idx + 1],
        cameraPos.z + this.biomePositions[idx + 2],
      );
      this._dummy.rotation.set(nowSec * 1.6 + phase, phase + nowSec, nowSec * 1.2);
      const s = theme === 'sakura' ? 1.15 + (i % 3) * 0.35 : 0.65 + (i % 3) * 0.2;
      this._dummy.scale.set(s, s, s);
      this._dummy.updateMatrix();
      this.biomeParticleMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.biomeParticleMesh.instanceMatrix.needsUpdate = true;
  }

  private syncPostProcessingUniforms(): void {
    const c = this.current;
    if (this.bloomEffect) {
      this.bloomEffect.intensity = c.bloomIntensity + this.lightningFlash * 0.25;
      this.bloomEffect.luminanceMaterial.threshold = c.bloomThreshold;
      this.bloomEffect.mipmapBlurPass.radius = c.bloomRadius;
    }
    if (this.filmicGradeEffect) {
      this.filmicGradeEffect.setParams(c.brightness, c.contrast, c.saturation);
    }
    if (this.vignetteEffect) {
      this.vignetteEffect.offset = c.vignetteOffset;
      this.vignetteEffect.darkness = c.vignetteDarkness;
    }
  }

  public getCurrentProfileSnapshot(): ActiveWeatherState {
    return this.current;
  }

  public getCurrentWeatherPreset(): WeatherPreset {
    return this.targetProfile.weather;
  }

  public render(dt: number, isGarage: boolean): boolean {
    if (isGarage || !this.composerEnabled || !this.composer || this.isSoftwareGl || this.composerFailed) {
      return false;
    }

    const prevToneMapping = this.renderer.toneMapping;
    try {
      // ToneMappingEffect applies ACES_FILMIC using renderer.toneMappingExposure on the final pass
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.composer.render(dt);
      this.renderer.toneMapping = prevToneMapping;
      return true;
    } catch (err) {
      this.renderer.toneMapping = prevToneMapping;
      console.warn('Composer render failed; disabling post-processing safely:', err);
      this.disposeComposer();
      this.composerFailed = true;
      return false;
    }
  }

  public dispose(): void {
    this.disposeComposer();
    this.scene.remove(this.skyMesh);
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();

    this.scene.remove(this.rainMesh);
    this.rainMesh.geometry.dispose();
    this.rainMaterial.dispose();

    this.scene.remove(this.snowMesh);
    this.snowMesh.geometry.dispose();
    this.snowMaterial.dispose();

    this.scene.remove(this.biomeParticleMesh);
    this.biomeParticleMesh.geometry.dispose();
    this.biomeParticleMaterial.dispose();

    this.scene.remove(this.sandMesh);
    this.sandMesh.geometry.dispose();
    this.sandMaterial.dispose();
  }
}
