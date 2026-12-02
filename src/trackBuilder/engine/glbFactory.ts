import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GLBAssetCatalogItem } from '../types/track';
import { createSponsorTexture } from './proceduralTextures';
import { extractLocalColliders } from './physicsColliders';
import type { ProjectGlbCatalogItem } from '../../shared/types';
import {
  fetchModelBufferWithSource,
  getResourceBasePathForEnvModels,
  setModelCdnBaseUrl,
} from '../../game/assetCache';

interface BlueprintSpec {
  id: string;
  name: string;
  category: GLBAssetCatalogItem['category'];
  description: string;
  defaultScale: number;
  footprintRadius: number;
  build: () => THREE.Group;
}

/**
 * Helper to center a group on X/Z and place its lowest bounding-box point cleanly at y = 0.
 */
function normalizeGroupPivot(group: THREE.Group): void {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return;
  const center = new THREE.Vector3();
  box.getCenter(center);
  const offsetX = -center.x;
  const offsetZ = -center.z;
  const offsetY = -box.min.y;
  group.children.forEach((child) => {
    child.position.x += offsetX;
    child.position.y += offsetY;
    child.position.z += offsetZ;
  });
  group.updateMatrixWorld(true);
}

function mat(
  color: number,
  roughness: number,
  metalness: number,
  extras?: Partial<THREE.MeshStandardMaterialParameters>,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...extras,
  });
}

function addPart(
  parent: THREE.Group,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  name?: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.rotation.set(rot[0], rot[1], rot[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (name) mesh.name = name;
  parent.add(mesh);
  return mesh;
}

/**
 * 18 rich, multi-part (4–12 sub-meshes) motorsport & scenery 3D models.
 * Each is exported into a genuine binary .glb buffer via GLTFExporter.
 */
const BLUEPRINTS: BlueprintSpec[] = [
  {
    id: 'gantry_arch',
    name: 'Start Gantry Arch',
    category: 'structures',
    description: 'Steel truss bridge with sponsor banner & 5-pod LED start lights',
    defaultScale: 1,
    footprintRadius: 9,
    build: () => {
      const g = new THREE.Group();
      const steel = mat(0x94a3b8, 0.28, 0.85);
      const darkSteel = mat(0x1e293b, 0.45, 0.72);
      const redGlow = mat(0xef4444, 0.2, 0.1, { emissive: new THREE.Color(0xef4444), emissiveIntensity: 1.6 });
      const bannerMat = mat(0xffffff, 0.5, 0.1, { map: createSponsorTexture('APEXFORGE GP', '#f59e0b') });

      // Twin truss columns
      addPart(g, new THREE.BoxGeometry(0.9, 8.2, 1.2), darkSteel, [-8.2, 4.1, 0]);
      addPart(g, new THREE.BoxGeometry(0.9, 8.2, 1.2), darkSteel, [8.2, 4.1, 0]);
      // Base footings
      addPart(g, new THREE.BoxGeometry(1.5, 0.5, 1.8), darkSteel, [-8.2, 0.25, 0]);
      addPart(g, new THREE.BoxGeometry(1.5, 0.5, 1.8), darkSteel, [8.2, 0.25, 0]);
      // Overhead beam + roof deck
      addPart(g, new THREE.BoxGeometry(17.8, 1.6, 1.4), steel, [0, 7.6, 0]);
      addPart(g, new THREE.BoxGeometry(18.2, 0.25, 1.7), darkSteel, [0, 8.5, 0]);
      // Front & rear sponsor boards
      addPart(g, new THREE.PlaneGeometry(14.5, 1.35), bannerMat, [0, 7.6, 0.72]);
      addPart(g, new THREE.PlaneGeometry(14.5, 1.35), bannerMat, [0, 7.6, -0.72], [0, Math.PI, 0]);
      // 5 Start light pods
      for (let i = -2; i <= 2; i++) {
        addPart(g, new THREE.BoxGeometry(0.55, 0.85, 0.4), darkSteel, [i * 0.9, 6.35, 0.4]);
        addPart(g, new THREE.CylinderGeometry(0.16, 0.16, 0.12, 12), redGlow, [i * 0.9, 6.35, 0.62], [Math.PI / 2, 0, 0], 'EmissiveNight');
      }
      return g;
    },
  },
  {
    id: 'pit_garage',
    name: 'Pit Lane Garage',
    category: 'structures',
    description: '3-bay team paddock garage with cantilevered canopy & pit wall',
    defaultScale: 1,
    footprintRadius: 10,
    build: () => {
      const g = new THREE.Group();
      const wall = mat(0xe2e8f0, 0.75, 0.05);
      const frame = mat(0x1e293b, 0.35, 0.78);
      const amber = mat(0xf59e0b, 0.4, 0.2, { emissive: new THREE.Color(0xf59e0b), emissiveIntensity: 0.4 });
      const shutter = mat(0x475569, 0.45, 0.55);

      // Main building block
      addPart(g, new THREE.BoxGeometry(16, 4.6, 7.5), wall, [0, 2.3, -1]);
      // Cantilevered roof deck + fascia
      addPart(g, new THREE.BoxGeometry(17.2, 0.45, 10.6), frame, [0, 4.8, 0.2]);
      addPart(g, new THREE.BoxGeometry(17.3, 0.22, 0.3), amber, [0, 4.7, 5.5], [0, 0, 0], 'EmissiveNight');
      // 3 Garage bay shutters
      for (let i = -1; i <= 1; i++) {
        addPart(g, new THREE.BoxGeometry(4.2, 3.2, 0.25), shutter, [i * 5.0, 1.6, 2.76]);
        addPart(g, new THREE.BoxGeometry(4.5, 0.3, 0.4), frame, [i * 5.0, 3.35, 2.8]);
      }
      // Roof hospitality railing + AC unit
      addPart(g, new THREE.BoxGeometry(16.6, 0.7, 0.15), frame, [0, 5.35, 5.1]);
      addPart(g, new THREE.BoxGeometry(2.4, 0.9, 1.6), shutter, [-5, 5.45, -2.5]);
      return g;
    },
  },
  {
    id: 'grandstand',
    name: 'Spectator Grandstand',
    category: 'structures',
    description: 'Tiered seating bleachers with angled shade canopy & safety rails',
    defaultScale: 1,
    footprintRadius: 10,
    build: () => {
      const g = new THREE.Group();
      const concrete = mat(0x64748b, 0.88, 0.05);
      const seat = mat(0xef4444, 0.52, 0.08);
      const steel = mat(0xcbd5e1, 0.25, 0.85);
      const canopy = mat(0x0f172a, 0.55, 0.4);

      // Base deck
      addPart(g, new THREE.BoxGeometry(15, 0.8, 7.5), concrete, [0, 0.4, 0]);
      // 4 Stepped seating tiers
      for (let i = 0; i < 4; i++) {
        addPart(g, new THREE.BoxGeometry(14.6, 0.7, 1.4), concrete, [0, 1.1 + i * 0.8, -2.2 + i * 1.45]);
        addPart(g, new THREE.BoxGeometry(14.2, 0.22, 0.75), seat, [0, 1.56 + i * 0.8, -2.2 + i * 1.45]);
      }
      // Rear canopy columns + angled roof
      for (const x of [-6.8, 0, 6.8]) {
        addPart(g, new THREE.CylinderGeometry(0.18, 0.22, 6.2, 10), steel, [x, 3.1, 3.2]);
      }
      addPart(g, new THREE.BoxGeometry(15.6, 0.24, 8.6), canopy, [0, 6.2, 0.4], [-0.18, 0, 0]);
      // Front guardrail
      addPart(g, new THREE.BoxGeometry(14.8, 0.85, 0.14), steel, [0, 1.2, -3.5]);
      return g;
    },
  },
  {
    id: 'timing_tower',
    name: 'Race Control Tower',
    category: 'structures',
    description: 'Multi-tier race control tower with glass cabin & telemetry mast',
    defaultScale: 1,
    footprintRadius: 4.5,
    build: () => {
      const g = new THREE.Group();
      const core = mat(0x334155, 0.65, 0.25);
      const trim = mat(0x94a3b8, 0.25, 0.85);
      const glass = mat(0x38bdf8, 0.1, 0.2, { emissive: new THREE.Color(0x0284c7), emissiveIntensity: 0.45 });
      const beacon = mat(0xf59e0b, 0.2, 0.1, { emissive: new THREE.Color(0xf59e0b), emissiveIntensity: 1.5 });

      addPart(g, new THREE.BoxGeometry(4.2, 1.2, 4.2), core, [0, 0.6, 0]);
      addPart(g, new THREE.CylinderGeometry(1.5, 1.8, 7.2, 8), core, [0, 4.8, 0]);
      // Glass observation cabin
      addPart(g, new THREE.CylinderGeometry(2.7, 2.3, 2.2, 8), glass, [0, 9.2, 0], [0, 0, 0], 'EmissiveNight');
      addPart(g, new THREE.CylinderGeometry(3.0, 2.9, 0.35, 8), trim, [0, 10.45, 0]);
      addPart(g, new THREE.CylinderGeometry(2.5, 2.5, 0.35, 8), trim, [0, 7.95, 0]);
      // Antenna mast + warning beacon
      addPart(g, new THREE.CylinderGeometry(0.08, 0.14, 3.2, 8), trim, [0, 12.1, 0]);
      addPart(g, new THREE.SphereGeometry(0.22, 10, 10), beacon, [0, 13.75, 0], [0, 0, 0], 'EmissiveNight');
      return g;
    },
  },
  {
    id: 'footbridge',
    name: 'Pedestrian Bridge',
    category: 'structures',
    description: 'Trackside arch walkway with twin stairways & glass gallery',
    defaultScale: 1,
    footprintRadius: 10.5,
    build: () => {
      const g = new THREE.Group();
      const steel = mat(0xcbd5e1, 0.3, 0.85);
      const deck = mat(0x1e293b, 0.72, 0.2);
      const glass = mat(0x93c5fd, 0.12, 0.25, { transparent: true, opacity: 0.65 });

      // Two side stair towers
      addPart(g, new THREE.BoxGeometry(2.4, 6.2, 2.6), deck, [-9.2, 3.1, 0]);
      addPart(g, new THREE.BoxGeometry(2.4, 6.2, 2.6), deck, [9.2, 3.1, 0]);
      // Span walkway
      addPart(g, new THREE.BoxGeometry(19.6, 0.55, 2.8), deck, [0, 6.2, 0]);
      addPart(g, new THREE.BoxGeometry(18.0, 2.1, 2.5), glass, [0, 7.5, 0]);
      addPart(g, new THREE.BoxGeometry(19.2, 0.35, 2.9), steel, [0, 8.7, 0]);
      // Arch ribs
      addPart(g, new THREE.BoxGeometry(19.4, 0.3, 0.25), steel, [0, 6.7, 1.45]);
      addPart(g, new THREE.BoxGeometry(19.4, 0.3, 0.25), steel, [0, 6.7, -1.45]);
      return g;
    },
  },
  {
    id: 'paddock_tent',
    name: 'Paddock Canopy',
    category: 'structures',
    description: 'Team hospitality tent with tensioned roof & aluminum frame',
    defaultScale: 1,
    footprintRadius: 4.5,
    build: () => {
      const g = new THREE.Group();
      const fabric = mat(0xf8fafc, 0.82, 0.02);
      const trim = mat(0xef4444, 0.6, 0.1);
      const pole = mat(0x94a3b8, 0.25, 0.88);
      const table = mat(0x1e293b, 0.55, 0.2);

      // 4 corner poles
      for (const [x, z] of [
        [-2.8, -2.8],
        [2.8, -2.8],
        [-2.8, 2.8],
        [2.8, 2.8],
      ]) {
        addPart(g, new THREE.CylinderGeometry(0.08, 0.08, 3.0, 8), pole, [x, 1.5, z]);
      }
      // Pyramid roof + valance
      addPart(g, new THREE.ConeGeometry(4.4, 1.5, 4), fabric, [0, 3.75, 0], [0, Math.PI / 4, 0]);
      addPart(g, new THREE.BoxGeometry(6.1, 0.35, 6.1), trim, [0, 2.95, 0]);
      // Pit table inside
      addPart(g, new THREE.BoxGeometry(2.4, 0.85, 1.1), table, [0, 0.425, 0]);
      return g;
    },
  },
  {
    id: 'tecpro_barrier',
    name: 'TecPro Barrier',
    category: 'safety',
    description: 'Interlocking red & white impact-absorbing trackside barrier',
    defaultScale: 1,
    footprintRadius: 3.2,
    build: () => {
      const g = new THREE.Group();
      const red = mat(0xdc2626, 0.48, 0.05);
      const white = mat(0xf1f5f9, 0.48, 0.05);
      const rubber = mat(0x111827, 0.85, 0.05);

      for (let i = 0; i < 4; i++) {
        const m = i % 2 === 0 ? red : white;
        addPart(g, new THREE.BoxGeometry(1.5, 1.15, 0.85), m, [-2.25 + i * 1.5, 0.65, 0]);
      }
      // Top strap & base feet
      addPart(g, new THREE.BoxGeometry(6.1, 0.14, 0.92), rubber, [0, 1.25, 0]);
      addPart(g, new THREE.BoxGeometry(6.1, 0.12, 1.05), rubber, [0, 0.06, 0]);
      return g;
    },
  },
  {
    id: 'tire_wall',
    name: 'Tire Stack Wall',
    category: 'safety',
    description: '3-row strapped motorsport tire barrier with painted apex tops',
    defaultScale: 1,
    footprintRadius: 2.5,
    build: () => {
      const g = new THREE.Group();
      const tire = mat(0x18181b, 0.88, 0.04);
      const band = mat(0xf59e0b, 0.45, 0.2);
      const geo = new THREE.TorusGeometry(0.36, 0.18, 10, 18);

      for (let col = -2; col <= 2; col++) {
        for (let row = 0; row < 3; row++) {
          addPart(g, geo, tire, [col * 0.92, 0.22 + row * 0.38, 0], [Math.PI / 2, 0, 0]);
        }
      }
      addPart(g, new THREE.BoxGeometry(4.8, 0.15, 0.95), band, [0, 1.22, 0]);
      return g;
    },
  },
  {
    id: 'catch_fence',
    name: 'Catch Fence',
    category: 'safety',
    description: 'Concrete jersey barrier topped with angled steel debris mesh',
    defaultScale: 1,
    footprintRadius: 3.4,
    build: () => {
      const g = new THREE.Group();
      const concrete = mat(0x94a3b8, 0.92, 0.02);
      const steel = mat(0x475569, 0.3, 0.82);
      const meshMat = mat(0xcbd5e1, 0.4, 0.6, { wireframe: true });

      // Concrete base
      addPart(g, new THREE.BoxGeometry(6.4, 1.1, 0.75), concrete, [0, 0.55, 0]);
      // 3 Angled support posts
      for (const x of [-2.8, 0, 2.8]) {
        addPart(g, new THREE.BoxGeometry(0.14, 2.8, 0.14), steel, [x, 2.35, -0.15], [0.16, 0, 0]);
      }
      // Wire mesh panel
      addPart(g, new THREE.PlaneGeometry(6.2, 2.5, 10, 5), meshMat, [0, 2.35, -0.15], [0.16, 0, 0]);
      return g;
    },
  },
  {
    id: 'apex_bollard',
    name: 'Apex Bollard Set',
    category: 'safety',
    description: 'Chicane curb plinth with 3 high-visibility flex bollards',
    defaultScale: 1,
    footprintRadius: 1.6,
    build: () => {
      const g = new THREE.Group();
      const base = mat(0x1e293b, 0.8, 0.1);
      const orange = mat(0xf97316, 0.4, 0.1);
      const stripe = mat(0xf8fafc, 0.25, 0.1);

      addPart(g, new THREE.BoxGeometry(2.6, 0.16, 0.75), base, [0, 0.08, 0]);
      for (const x of [-0.9, 0, 0.9]) {
        addPart(g, new THREE.CylinderGeometry(0.1, 0.12, 1.05, 12), orange, [x, 0.68, 0]);
        addPart(g, new THREE.CylinderGeometry(0.105, 0.105, 0.22, 12), stripe, [x, 0.95, 0]);
      }
      return g;
    },
  },
  {
    id: 'brake_board',
    name: '100m Brake Board',
    category: 'safety',
    description: 'High-contrast corner braking marker sign on twin steel posts',
    defaultScale: 1,
    footprintRadius: 1.4,
    build: () => {
      const g = new THREE.Group();
      const post = mat(0x94a3b8, 0.3, 0.85);
      const board = mat(0xffffff, 0.5, 0.1, { map: createSponsorTexture('100m', '#ef4444') });
      const back = mat(0x1e293b, 0.65, 0.3);

      addPart(g, new THREE.CylinderGeometry(0.06, 0.06, 2.4, 8), post, [-0.85, 1.2, 0]);
      addPart(g, new THREE.CylinderGeometry(0.06, 0.06, 2.4, 8), post, [0.85, 1.2, 0]);
      addPart(g, new THREE.BoxGeometry(2.2, 1.15, 0.12), back, [0, 2.0, 0]);
      addPart(g, new THREE.PlaneGeometry(2.1, 1.05), board, [0, 2.0, 0.07]);
      return g;
    },
  },
  {
    id: 'floodlight_tower',
    name: 'Floodlight Tower',
    category: 'lighting',
    description: 'Stadium LED floodlight mast that illuminates night circuits',
    defaultScale: 1,
    footprintRadius: 2.0,
    build: () => {
      const g = new THREE.Group();
      const concrete = mat(0x475569, 0.9, 0.05);
      const steel = mat(0xcbd5e1, 0.28, 0.85);
      const housing = mat(0x0f172a, 0.45, 0.6);
      const bulb = mat(0xfef08a, 0.15, 0.1, {
        emissive: new THREE.Color(0xfef08a),
        emissiveIntensity: 1.4,
      });

      addPart(g, new THREE.CylinderGeometry(0.7, 0.85, 0.9, 10), concrete, [0, 0.45, 0]);
      addPart(g, new THREE.CylinderGeometry(0.2, 0.35, 11.5, 12), steel, [0, 6.2, 0]);
      addPart(g, new THREE.BoxGeometry(3.6, 0.28, 0.35), steel, [0, 12.0, 0.15]);
      // 4 LED pods
      for (const x of [-1.35, -0.45, 0.45, 1.35]) {
        addPart(g, new THREE.BoxGeometry(0.65, 0.55, 0.4), housing, [x, 12.35, 0.35], [0.35, 0, 0]);
        addPart(g, new THREE.PlaneGeometry(0.55, 0.45), bulb, [x, 12.26, 0.56], [0.35, 0, 0], 'EmissiveNight');
      }
      return g;
    },
  },
  {
    id: 'marshal_post',
    name: 'Marshal Post',
    category: 'lighting',
    description: 'Trackside steward shelter with safety rail & digital flag panel',
    defaultScale: 1,
    footprintRadius: 2.2,
    build: () => {
      const g = new THREE.Group();
      const base = mat(0x64748b, 0.85, 0.1);
      const orange = mat(0xf97316, 0.42, 0.2);
      const canopy = mat(0xf8fafc, 0.7, 0.05);
      const flagLED = mat(0x22c55e, 0.2, 0.1, { emissive: new THREE.Color(0x22c55e), emissiveIntensity: 1.3 });

      addPart(g, new THREE.BoxGeometry(2.6, 0.9, 2.2), base, [0, 0.45, 0]);
      addPart(g, new THREE.BoxGeometry(2.5, 1.1, 0.12), orange, [0, 1.45, -1.0]);
      addPart(g, new THREE.CylinderGeometry(0.06, 0.06, 2.2, 8), orange, [-1.15, 2.0, 0.9]);
      addPart(g, new THREE.CylinderGeometry(0.06, 0.06, 2.2, 8), orange, [1.15, 2.0, 0.9]);
      addPart(g, new THREE.BoxGeometry(2.8, 0.16, 2.4), canopy, [0, 3.1, 0], [-0.08, 0, 0]);
      addPart(g, new THREE.BoxGeometry(0.7, 0.7, 0.15), flagLED, [1.3, 2.6, 0], [0, 0, 0], 'EmissiveNight');
      return g;
    },
  },
  {
    id: 'pine_tree',
    name: 'Motorsport Pine',
    category: 'scenery',
    description: 'Multi-tiered evergreen pine tree for circuit perimeter foliage',
    defaultScale: 1,
    footprintRadius: 2.2,
    build: () => {
      const g = new THREE.Group();
      const bark = mat(0x5c4033, 0.92, 0.02);
      const foliageA = mat(0x1f4d2e, 0.85, 0.02);
      const foliageB = mat(0x27623a, 0.82, 0.02);

      addPart(g, new THREE.CylinderGeometry(0.24, 0.38, 2.6, 8), bark, [0, 1.3, 0]);
      addPart(g, new THREE.ConeGeometry(2.2, 3.2, 9), foliageA, [0, 3.3, 0]);
      addPart(g, new THREE.ConeGeometry(1.75, 2.8, 9), foliageB, [0, 4.9, 0]);
      addPart(g, new THREE.ConeGeometry(1.2, 2.4, 9), foliageA, [0, 6.4, 0]);
      addPart(g, new THREE.ConeGeometry(0.65, 1.7, 8), foliageB, [0, 7.6, 0]);
      return g;
    },
  },
  {
    id: 'canyon_rock',
    name: 'Boulder Outcrop',
    category: 'scenery',
    description: 'Layered rock formation cluster for terrain & canyon edging',
    defaultScale: 1,
    footprintRadius: 3.0,
    build: () => {
      const g = new THREE.Group();
      const rockA = mat(0x78716c, 0.94, 0.03);
      const rockB = mat(0x57534e, 0.92, 0.04);

      addPart(g, new THREE.DodecahedronGeometry(1.85, 1), rockA, [0, 1.15, 0], [0.2, 0.4, 0.1]);
      addPart(g, new THREE.DodecahedronGeometry(1.35, 0), rockB, [-1.4, 0.85, 0.7], [0.5, 0.1, 0.3]);
      addPart(g, new THREE.DodecahedronGeometry(1.15, 0), rockB, [1.35, 0.72, -0.5], [0.1, 0.8, 0.2]);
      return g;
    },
  },
  {
    id: 'mountain_peak',
    name: 'Alpine Mountain',
    category: 'scenery',
    description: 'Layered faceted peak with snow cap & foothill ridges (blend & sink ready)',
    defaultScale: 1,
    footprintRadius: 12,
    build: () => {
      const g = new THREE.Group();
      const baseRock = mat(0x4b5c58, 0.94, 0.02);
      const midSlope = mat(0x5b6e6a, 0.9, 0.03);
      const snowCap = mat(0xe2e8f0, 0.72, 0.05);

      // Main peak + side ridges + snow crest
      addPart(g, new THREE.ConeGeometry(11.5, 16, 7), baseRock, [0, 8, 0], [0, 0.3, 0]);
      addPart(g, new THREE.ConeGeometry(8.5, 11, 6), midSlope, [-5.5, 5.5, 3.2], [0.06, 0.9, -0.05]);
      addPart(g, new THREE.ConeGeometry(7.2, 9.5, 6), midSlope, [5.8, 4.75, -2.5], [-0.04, 1.4, 0.05]);
      addPart(g, new THREE.ConeGeometry(3.8, 5.2, 7), snowCap, [0, 13.6, 0], [0, 0.3, 0]);
      return g;
    },
  },
  {
    id: 'rock_ridge',
    name: 'Mountain Ridge',
    category: 'scenery',
    description: 'Wide rugged cliff ridge for perimeter blending & terrain framing',
    defaultScale: 1,
    footprintRadius: 13,
    build: () => {
      const g = new THREE.Group();
      const cliffA = mat(0x64748b, 0.93, 0.04);
      const cliffB = mat(0x475569, 0.95, 0.02);

      addPart(g, new THREE.ConeGeometry(9.5, 11.5, 6), cliffA, [-4.2, 5.75, 0], [0.04, 0.4, 0]);
      addPart(g, new THREE.ConeGeometry(10.5, 13.5, 7), cliffB, [2.5, 6.75, -1.2], [0, 1.1, -0.04]);
      addPart(g, new THREE.ConeGeometry(7.0, 8.2, 5), cliffA, [7.8, 4.1, 1.8], [-0.05, 0.2, 0.06]);
      return g;
    },
  },
  {
    id: 'billboard_arch',
    name: 'Trackside Billboard',
    category: 'scenery',
    description: 'Elevated trackside sponsor hoarding on steel stanchions',
    defaultScale: 1,
    footprintRadius: 4.5,
    build: () => {
      const g = new THREE.Group();
      const steel = mat(0x334155, 0.35, 0.8);
      const sign = mat(0xffffff, 0.45, 0.08, { map: createSponsorTexture('VELOCE MOTORSPORT', '#ef4444') });

      addPart(g, new THREE.CylinderGeometry(0.16, 0.2, 3.6, 8), steel, [-3.2, 1.8, 0]);
      addPart(g, new THREE.CylinderGeometry(0.16, 0.2, 3.6, 8), steel, [3.2, 1.8, 0]);
      addPart(g, new THREE.BoxGeometry(8.6, 2.2, 0.26), steel, [0, 3.8, 0]);
      addPart(g, new THREE.PlaneGeometry(8.3, 1.95), sign, [0, 3.8, 0.15]);
      addPart(g, new THREE.PlaneGeometry(8.3, 1.95), sign, [0, 3.8, -0.15], [0, Math.PI, 0]);
      return g;
    },
  },
  {
    id: 'helipad',
    name: 'Medical Helipad',
    category: 'scenery',
    description: 'Raised trackside rescue pad with illuminated perimeter beacons',
    defaultScale: 1,
    footprintRadius: 5.5,
    build: () => {
      const g = new THREE.Group();
      const concrete = mat(0x475569, 0.88, 0.06);
      const yellow = mat(0xfacc15, 0.5, 0.1);
      const beacon = mat(0x38bdf8, 0.2, 0.1, { emissive: new THREE.Color(0x38bdf8), emissiveIntensity: 1.5 });

      addPart(g, new THREE.CylinderGeometry(5.2, 5.6, 0.35, 8), concrete, [0, 0.175, 0]);
      addPart(g, new THREE.RingGeometry(3.6, 4.1, 24), yellow, [0, 0.36, 0], [-Math.PI / 2, 0, 0]);
      // Letter H
      addPart(g, new THREE.BoxGeometry(0.55, 0.04, 3.2), yellow, [-1.1, 0.37, 0]);
      addPart(g, new THREE.BoxGeometry(0.55, 0.04, 3.2), yellow, [1.1, 0.37, 0]);
      addPart(g, new THREE.BoxGeometry(2.2, 0.04, 0.55), yellow, [0, 0.37, 0]);
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        addPart(g, new THREE.CylinderGeometry(0.14, 0.16, 0.22, 8), beacon, [Math.cos(a) * 4.8, 0.45, Math.sin(a) * 4.8], [0, 0, 0], 'EmissiveNight');
      }
      return g;
    },
  },
  {
    id: 'gt_race_car',
    name: 'GT Race Car',
    category: 'vehicles',
    description: 'Aerodynamic GT coupe with splitter, canopy, rear wing & alloy wheels',
    defaultScale: 1,
    footprintRadius: 2.6,
    build: () => {
      const g = new THREE.Group();
      const body = mat(0xef4444, 0.2, 0.65);
      const carbon = mat(0x111827, 0.5, 0.4);
      const canopy = mat(0x0f172a, 0.1, 0.8);
      const tire = mat(0x18181b, 0.85, 0.05);
      const rim = mat(0xe2e8f0, 0.2, 0.9);
      const headlight = mat(0xfef9c3, 0.1, 0.1, { emissive: new THREE.Color(0xfef9c3), emissiveIntensity: 1.5 });
      const taillight = mat(0xdc2626, 0.2, 0.1, { emissive: new THREE.Color(0xef4444), emissiveIntensity: 1.4 });

      // Lower chassis + sculpted upper body
      addPart(g, new THREE.BoxGeometry(2.05, 0.48, 4.55), body, [0, 0.46, 0]);
      addPart(g, new THREE.BoxGeometry(1.72, 0.34, 2.2), body, [0, 0.78, 0.25]);
      // Cockpit glass dome
      addPart(g, new THREE.BoxGeometry(1.42, 0.42, 1.85), canopy, [0, 0.95, -0.15]);
      // Front aero splitter + rear wing
      addPart(g, new THREE.BoxGeometry(2.14, 0.1, 0.7), carbon, [0, 0.22, 2.18]);
      addPart(g, new THREE.BoxGeometry(2.1, 0.08, 0.55), carbon, [0, 1.24, -2.05]);
      addPart(g, new THREE.BoxGeometry(0.1, 0.5, 0.3), carbon, [-0.68, 0.96, -2.02]);
      addPart(g, new THREE.BoxGeometry(0.1, 0.5, 0.3), carbon, [0.68, 0.96, -2.02]);
      // Headlights & Taillight bar
      addPart(g, new THREE.BoxGeometry(0.38, 0.14, 0.12), headlight, [-0.68, 0.52, 2.26], [0, 0, 0], 'EmissiveNight');
      addPart(g, new THREE.BoxGeometry(0.38, 0.14, 0.12), headlight, [0.68, 0.52, 2.26], [0, 0, 0], 'EmissiveNight');
      addPart(g, new THREE.BoxGeometry(1.68, 0.12, 0.1), taillight, [0, 0.62, -2.27], [0, 0, 0], 'EmissiveNight');
      // 4 Wheels
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 18);
      const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.32, 12);
      for (const [wx, wz] of [
        [-0.98, 1.42],
        [0.98, 1.42],
        [-0.98, -1.42],
        [0.98, -1.42],
      ]) {
        addPart(g, wheelGeo, tire, [wx, 0.36, wz], [0, 0, Math.PI / 2]);
        addPart(g, rimGeo, rim, [wx, 0.36, wz], [0, 0, Math.PI / 2]);
      }
      return g;
    },
  },
  {
    id: 'safety_car',
    name: 'Track Safety Car',
    category: 'vehicles',
    description: 'Official pace vehicle with roof LED light bar & racing livery',
    defaultScale: 1,
    footprintRadius: 2.6,
    build: () => {
      const g = new THREE.Group();
      const body = mat(0xe2e8f0, 0.25, 0.55);
      const stripe = mat(0xf59e0b, 0.35, 0.25);
      const glass = mat(0x0f172a, 0.1, 0.8);
      const tire = mat(0x18181b, 0.85, 0.05);
      const lightbar = mat(0xf59e0b, 0.2, 0.1, { emissive: new THREE.Color(0xf59e0b), emissiveIntensity: 1.6 });

      addPart(g, new THREE.BoxGeometry(2.0, 0.52, 4.5), body, [0, 0.48, 0]);
      addPart(g, new THREE.BoxGeometry(1.5, 0.48, 2.0), glass, [0, 0.96, -0.1]);
      addPart(g, new THREE.BoxGeometry(0.45, 0.04, 4.52), stripe, [0, 0.76, 0]);
      addPart(g, new THREE.BoxGeometry(1.25, 0.16, 0.32), lightbar, [0, 1.28, -0.1], [0, 0, 0], 'EmissiveNight');
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 16);
      for (const [wx, wz] of [
        [-0.96, 1.4],
        [0.96, 1.4],
        [-0.96, -1.4],
        [0.96, -1.4],
      ]) {
        addPart(g, wheelGeo, tire, [wx, 0.36, wz], [0, 0, Math.PI / 2]);
      }
      return g;
    },
  },
  {
    id: 'pit_cart',
    name: 'Pit Tire & Fuel Cart',
    category: 'vehicles',
    description: 'Trackside pit trolley with spare slick tires & nitrogen tank',
    defaultScale: 1,
    footprintRadius: 1.5,
    build: () => {
      const g = new THREE.Group();
      const frame = mat(0xef4444, 0.35, 0.55);
      const steel = mat(0xcbd5e1, 0.25, 0.85);
      const tire = mat(0x18181b, 0.86, 0.04);
      const tank = mat(0x38bdf8, 0.3, 0.65);

      addPart(g, new THREE.BoxGeometry(1.4, 0.16, 2.2), frame, [0, 0.32, 0]);
      addPart(g, new THREE.BoxGeometry(0.1, 1.2, 2.1), steel, [-0.65, 0.9, 0]);
      addPart(g, new THREE.CylinderGeometry(0.2, 0.2, 1.15, 12), tank, [-0.3, 0.96, -0.65]);
      // Stacked slick tires
      const tireGeo = new THREE.TorusGeometry(0.28, 0.14, 10, 16);
      for (let i = 0; i < 3; i++) {
        addPart(g, tireGeo, tire, [0.25, 0.52 + i * 0.28, 0.45], [Math.PI / 2, 0, 0]);
      }
      // Caster wheels
      const caster = new THREE.CylinderGeometry(0.14, 0.14, 0.1, 10);
      for (const [wx, wz] of [
        [-0.6, 0.9],
        [0.6, 0.9],
        [-0.6, -0.9],
        [0.6, -0.9],
      ]) {
        addPart(g, caster, tire, [wx, 0.14, wz], [0, 0, Math.PI / 2]);
      }
      return g;
    },
  },
  {
    id: 'trophy_podium',
    name: 'Victory Podium',
    category: 'vehicles',
    description: '3-step championship podium with backdrop arch & trophy cup',
    defaultScale: 1,
    footprintRadius: 3.0,
    build: () => {
      const g = new THREE.Group();
      const base = mat(0x1e293b, 0.55, 0.3);
      const trim = mat(0xf59e0b, 0.25, 0.8);
      const gold = mat(0xfbbf24, 0.15, 0.92);

      // P1, P2, P3 steps
      addPart(g, new THREE.BoxGeometry(1.6, 1.2, 1.6), base, [0, 0.6, 0]);
      addPart(g, new THREE.BoxGeometry(1.5, 0.85, 1.5), base, [-1.65, 0.425, 0]);
      addPart(g, new THREE.BoxGeometry(1.5, 0.55, 1.5), base, [1.65, 0.275, 0]);
      // Backdrop wall + accent
      addPart(g, new THREE.BoxGeometry(5.2, 2.8, 0.22), base, [0, 1.4, -0.95]);
      addPart(g, new THREE.BoxGeometry(5.2, 0.18, 0.26), trim, [0, 2.8, -0.95]);
      // Trophy on P1
      addPart(g, new THREE.CylinderGeometry(0.22, 0.08, 0.5, 12), gold, [0, 1.48, 0]);
      return g;
    },
  },
];

const CUSTOM_STUDIO_GLB_DB = 'turbo_drifter_studio_custom_glbs_v1';
const CUSTOM_STUDIO_GLB_STORE = 'models';
const STUDIO_THUMB_DB = 'turbo_drifter_studio_thumbs_v1';
const STUDIO_THUMB_STORE = 'thumbs';

interface StoredCustomStudioGlb {
  id: string;
  name: string;
  fileName: string;
  glbBuffer: ArrayBuffer;
  thumbnailUrl: string;
  defaultScale: number;
  footprintRadius: number;
  createdAt: number;
}

function openStudioDb(name: string, storeName: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function listStoredCustomGlbs(): Promise<StoredCustomStudioGlb[]> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_STUDIO_GLB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredCustomStudioGlb[]) : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    } finally {
      db.close();
    }
  });
}

async function saveStoredCustomGlb(entry: StoredCustomStudioGlb): Promise<void> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readwrite');
        tx.objectStore(CUSTOM_STUDIO_GLB_STORE).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          const err = tx.error;
          if (err?.name === 'QuotaExceededError') {
            reject(new Error('Browser storage quota exceeded. Remove older custom models to free space.'));
          } else {
            resolve();
          }
        };
      } catch (err) {
        if ((err as { name?: string })?.name === 'QuotaExceededError') {
          reject(new Error('Browser storage quota exceeded. Remove older custom models to free space.'));
        } else {
          resolve();
        }
      }
    });
  } finally {
    db.close();
  }
}

async function deleteStoredCustomGlb(id: string): Promise<void> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readwrite');
      tx.objectStore(CUSTOM_STUDIO_GLB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

async function getCachedThumb(id: string): Promise<string | null> {
  const db = await openStudioDb(STUDIO_THUMB_DB, STUDIO_THUMB_STORE);
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STUDIO_THUMB_STORE, 'readonly');
      const req = tx.objectStore(STUDIO_THUMB_STORE).get(id);
      req.onsuccess = () => {
        const res = req.result as { id: string; url?: string } | undefined;
        resolve(res?.url ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

async function putCachedThumb(id: string, url: string): Promise<void> {
  const db = await openStudioDb(STUDIO_THUMB_DB, STUDIO_THUMB_STORE);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STUDIO_THUMB_STORE, 'readwrite');
      tx.objectStore(STUDIO_THUMB_STORE).put({ id, url });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

function normalizeParsedAssetScale(group: THREE.Group, category: GLBAssetCatalogItem['category']): void {
  normalizeGroupPivot(group);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return;
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);

  if (category === 'vehicles') {
    const scaleFactor = 4.6 / maxDim;
    group.scale.multiplyScalar(scaleFactor);
    normalizeGroupPivot(group);
    return;
  }

  // Keep project environment props at usable circuit scale if authored in cm/mm or huge scenes
  if (maxDim > 38) {
    const targetMax = category === 'structures' ? 18 : 10;
    group.scale.multiplyScalar(targetMax / maxDim);
    normalizeGroupPivot(group);
  } else if (maxDim < 0.75) {
    group.scale.multiplyScalar(2.4 / maxDim);
    normalizeGroupPivot(group);
  }
}

export class GLBAssetFactory {
  private exporter = new GLTFExporter();
  private loader = new GLTFLoader();
  private dracoLoader = new DRACOLoader();
  private ktx2Loader = new KTX2Loader();
  private ktx2Detected = false;
  private catalog: GLBAssetCatalogItem[] = [];
  private templateCache = new Map<string, THREE.Group>();
  private inFlightLoads = new Map<string, Promise<THREE.Group | null>>();
  private thumbQueue: Promise<void> = Promise.resolve();
  private thumbCtx: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pmremTex: THREE.Texture | null;
  } | null = null;
  private releaseEpoch = 0;
  private initialized = false;
  private initPromise: Promise<GLBAssetCatalogItem[]> | null = null;

  constructor() {
    this.dracoLoader.setDecoderPath('/draco/');
    this.loader.setDRACOLoader(this.dracoLoader);
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    this.ktx2Loader.setTranscoderPath('/basis/');
  }

  private ensureKtx2Support(renderer: THREE.WebGLRenderer | null) {
    if (this.ktx2Detected || !renderer) return;
    try {
      this.ktx2Loader.detectSupport(renderer);
      this.loader.setKTX2Loader(this.ktx2Loader);
      this.ktx2Detected = true;
    } catch {
      // Ignore if KTX2 feature detection fails on software/fallback contexts
    }
  }

  private getSharedThumbContext(): {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pmremTex: THREE.Texture | null;
  } | null {
    if (this.thumbCtx) return this.thumbCtx;
    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
      renderer.setSize(160, 120);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      this.ensureKtx2Support(renderer);

      const scene = new THREE.Scene();
      let pmremTex: THREE.Texture | null = null;
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        pmremTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = pmremTex;
        pmrem.dispose();
      } catch {
        pmremTex = null;
      }

      const key = new THREE.DirectionalLight(0xfff5e4, 2.0);
      key.position.set(8, 12, 10);
      const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.85);
      scene.add(key, hemi);

      const camera = new THREE.PerspectiveCamera(36, 160 / 120, 0.1, 200);
      this.thumbCtx = { renderer, scene, camera, pmremTex };
      return this.thumbCtx;
    } catch {
      return null;
    }
  }

  private disposeSharedThumbContext(): void {
    const ctx = this.thumbCtx;
    if (!ctx) return;
    this.thumbCtx = null;
    try {
      ctx.scene.environment = null;
      ctx.pmremTex?.dispose();
      ctx.renderer.forceContextLoss();
      ctx.renderer.dispose();
    } catch {
      // ignore disposal failures
    }
  }

  async initialize(): Promise<GLBAssetCatalogItem[]> {
    if (this.initialized) {
      await this.refreshProjectCatalog(false);
      return this.catalog;
    }
    if (this.initPromise) return this.initPromise;

    const epoch = this.releaseEpoch;
    this.initPromise = (async () => {
      const thumbCtx = this.getSharedThumbContext();
      const blueprintItems: GLBAssetCatalogItem[] = [];

      for (const bp of BLUEPRINTS) {
        if (this.releaseEpoch !== epoch) return this.catalog;
        const group = bp.build();
        normalizeGroupPivot(group);

        const glbBuffer = await this.exportGroupToGLB(group);
        const blob = new Blob([glbBuffer], { type: 'model/gltf-binary' });
        const glbUrl = URL.createObjectURL(blob);

        let thumbnailUrl = '';
        if (thumbCtx) {
          thumbnailUrl = this.renderModelThumbnail(
            group,
            thumbCtx.renderer,
            thumbCtx.scene,
            thumbCtx.camera,
          );
        }

        const parsedGroup = await this.parseGLBBuffer(glbBuffer);
        extractLocalColliders(bp.id, parsedGroup);
        this.templateCache.set(bp.id, parsedGroup);

        blueprintItems.push({
          id: bp.id,
          name: bp.name,
          category: bp.category,
          description: bp.description,
          fileName: `${bp.id}.glb`,
          glbBuffer,
          glbUrl,
          thumbnailUrl,
          defaultScale: bp.defaultScale,
          footprintRadius: bp.footprintRadius,
          source: 'blueprint',
          compressed: true,
        });
      }

      const customItems = await this.loadPersistedCustomItems();
      const projectItems = await this.fetchProjectCatalogItems();
      if (this.releaseEpoch !== epoch) {
        for (const item of [...customItems, ...blueprintItems]) {
          if (item.glbUrl.startsWith('blob:')) URL.revokeObjectURL(item.glbUrl);
        }
        return this.catalog;
      }
      this.catalog = [...customItems, ...blueprintItems, ...projectItems];
      this.initialized = true;
      return this.catalog;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private async loadPersistedCustomItems(): Promise<GLBAssetCatalogItem[]> {
    const stored = await listStoredCustomGlbs();
    const out: GLBAssetCatalogItem[] = [];
    for (const entry of stored.sort((a, b) => b.createdAt - a.createdAt)) {
      const blob = new Blob([entry.glbBuffer], { type: 'model/gltf-binary' });
      const glbUrl = URL.createObjectURL(blob);
      out.push({
        id: entry.id,
        name: entry.name,
        category: 'custom',
        description: 'Device-local compressed custom 3D model',
        fileName: entry.fileName,
        glbBuffer: entry.glbBuffer,
        glbUrl,
        thumbnailUrl: entry.thumbnailUrl,
        defaultScale: entry.defaultScale,
        footprintRadius: entry.footprintRadius,
        source: 'custom',
        compressed: true,
        sourceBytes: entry.glbBuffer.byteLength,
        optimizedBytes: entry.glbBuffer.byteLength,
        isCustom: true,
      });
    }
    return out;
  }

  private async fetchProjectCatalogItems(forceRefresh = false): Promise<GLBAssetCatalogItem[]> {
    try {
      const url = forceRefresh ? '/api/models/catalog?refresh=1' : '/api/models/catalog';
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: ProjectGlbCatalogItem[]; cdnBaseUrl?: string };
      if (data.cdnBaseUrl) {
        setModelCdnBaseUrl(data.cdnBaseUrl);
      }
      if (!Array.isArray(data.models)) return [];

      const items: GLBAssetCatalogItem[] = [];
      for (const m of data.models) {
        const cachedThumb = await getCachedThumb(m.id);
        items.push({
          id: m.id,
          name: m.name,
          category: m.category,
          description: m.description,
          fileName: m.fileName,
          glbUrl: m.glbUrl,
          optimizedUrl: m.optimizedUrl,
          cdnUrl: m.cdnUrl,
          thumbnailUrl: cachedThumb || '',
          defaultScale: m.defaultScale,
          footprintRadius: m.footprintRadius,
          source: 'project',
          compressed: m.compressed,
          sourceBytes: m.sourceBytes,
          optimizedBytes: m.optimizedBytes,
        });
      }
      return items;
    } catch {
      return [];
    }
  }

  async refreshProjectCatalog(forceRefresh = false): Promise<GLBAssetCatalogItem[]> {
    if (!this.initialized) return this.initialize();
    const freshProjectItems = await this.fetchProjectCatalogItems(forceRefresh);
    if (freshProjectItems.length === 0) return this.catalog;

    const existingThumbs = new Map<string, string>();
    for (const item of this.catalog) {
      if (item.thumbnailUrl) existingThumbs.set(item.id, item.thumbnailUrl);
    }
    const mergedProject = freshProjectItems.map((item) => ({
      ...item,
      thumbnailUrl: item.thumbnailUrl || existingThumbs.get(item.id) || '',
    }));

    const nonProject = this.catalog.filter((item) => item.source !== 'project');
    this.catalog = [...nonProject, ...mergedProject];
    return this.catalog;
  }

  getCatalog(): GLBAssetCatalogItem[] {
    return this.catalog;
  }

  getAssetMeta(assetId: string): GLBAssetCatalogItem | undefined {
    return this.catalog.find((c) => c.id === assetId);
  }

  async deleteCustomAsset(assetId: string): Promise<void> {
    await deleteStoredCustomGlb(assetId);
    this.templateCache.delete(assetId);
    this.catalog = this.catalog.filter((c) => c.id !== assetId);
  }

  /**
   * Downloads and caches all Track Studio GLB models when opening Studio,
   * pulling already-downloaded vehicles/map props from browser cache at ~0ms.
   */
  async preloadStudioCatalog(
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<GLBAssetCatalogItem[]> {
    const epoch = this.releaseEpoch;
    const items = await this.initialize();
    if (this.releaseEpoch !== epoch) return items;

    const projectItems = items.filter((item) => item.source === 'project');
    const total = projectItems.length;
    if (total === 0) {
      onProgress?.(1, 1);
      return items;
    }

    let loaded = 0;
    onProgress?.(0, total);
    let cursor = 0;
    const worker = async () => {
      while (cursor < projectItems.length) {
        if (this.releaseEpoch !== epoch) return;
        const item = projectItems[cursor++];
        try {
          await this.loadTemplateForAsset(item);
        } catch {
          // Ignore individual asset failure; item still renders fallback error cleanly if selected
        } finally {
          loaded += 1;
          if (this.releaseEpoch === epoch) {
            onProgress?.(loaded, total);
          }
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(4, total) }, () => worker()));
    return this.catalog;
  }

  /**
   * Releases Track Studio GPU memory (parsed Three.js meshes/textures, offscreen WebGL context,
   * and blob: URLs) on exit while keeping binary GLB files cached in IndexedDB & CacheStorage.
   */
  releaseStudioMemory(): void {
    this.releaseEpoch += 1;

    for (const group of this.templateCache.values()) {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (!mat) continue;
          const std = mat as THREE.MeshStandardMaterial;
          for (const tex of [
            std.map,
            std.alphaMap,
            std.emissiveMap,
            std.normalMap,
            std.roughnessMap,
            std.metalnessMap,
            std.aoMap,
          ]) {
            tex?.dispose();
          }
          mat.dispose();
        }
      });
    }
    this.templateCache.clear();
    this.inFlightLoads.clear();

    for (const item of this.catalog) {
      if (item.glbUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(item.glbUrl);
        } catch {
          // ignore
        }
      }
    }
    this.catalog = [];
    this.initialized = false;
    this.initPromise = null;
    this.disposeSharedThumbContext();
  }

  private async loadTemplateForAsset(meta: GLBAssetCatalogItem): Promise<THREE.Group | null> {
    const cached = this.templateCache.get(meta.id);
    if (cached) return cached;

    const existingPromise = this.inFlightLoads.get(meta.id);
    if (existingPromise) return existingPromise;

    const epoch = this.releaseEpoch;
    const loadPromise = (async () => {
      try {
        let buffer = meta.glbBuffer;
        let resourcePath = '';
        if (!buffer) {
          const sourceUrl = meta.glbUrl || meta.optimizedUrl || '';
          if (!sourceUrl) return null;
          const fetched = await fetchModelBufferWithSource(sourceUrl, {
            explicitCdnUrl: meta.cdnUrl,
            validateGlb: false,
          });
          buffer = fetched.buffer;
          if (fetched.relativePath.startsWith('env/')) {
            resourcePath = getResourceBasePathForEnvModels(fetched.fromCdn);
          }
        }
        if (!buffer || buffer.byteLength === 0 || this.releaseEpoch !== epoch) return null;

        const parsed = await this.parseGLBBuffer(buffer, resourcePath);
        if (this.releaseEpoch !== epoch) return null;
        if (meta.source === 'project') {
          normalizeParsedAssetScale(parsed, meta.category);
        }
        extractLocalColliders(meta.id, parsed);
        this.templateCache.set(meta.id, parsed);
        return parsed;
      } catch {
        return null;
      } finally {
        this.inFlightLoads.delete(meta.id);
      }
    })();

    this.inFlightLoads.set(meta.id, loadPromise);
    return loadPromise;
  }

  /**
   * Lazily renders & caches a crisp 3D thumbnail for project GLBs on demand.
   */
  requestAssetThumbnail(assetId: string): Promise<string | null> {
    const meta = this.getAssetMeta(assetId);
    if (!meta) return Promise.resolve(null);
    if (meta.thumbnailUrl) return Promise.resolve(meta.thumbnailUrl);

    const task = this.thumbQueue.then(async () => {
      const current = this.getAssetMeta(assetId);
      if (!current) return null;
      if (current.thumbnailUrl) return current.thumbnailUrl;

      const stored = await getCachedThumb(assetId);
      if (stored) {
        current.thumbnailUrl = stored;
        return stored;
      }

      const template = await this.loadTemplateForAsset(current);
      if (!template) return null;

      const thumbCtx = this.getSharedThumbContext();
      if (!thumbCtx) return null;
      try {
        const dataUrl = this.renderModelThumbnail(
          template,
          thumbCtx.renderer,
          thumbCtx.scene,
          thumbCtx.camera,
        );
        current.thumbnailUrl = dataUrl;
        void putCachedThumb(assetId, dataUrl);
        return dataUrl;
      } catch {
        return null;
      }
    });

    this.thumbQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  /**
   * Returns a fresh clone of the GLB-parsed THREE.Group for scene placement.
   */
  async instantiateAsset(assetId: string): Promise<THREE.Group | null> {
    let meta = this.getAssetMeta(assetId);
    if (!meta && !this.initialized) {
      await this.initialize();
      meta = this.getAssetMeta(assetId);
    }

    const template =
      this.templateCache.get(assetId) ?? (meta ? await this.loadTemplateForAsset(meta) : null);
    if (!template) return null;

    const clone = template.clone(true);
    clone.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    });
    return clone;
  }

  /**
   * Imports a user-supplied 3D model (.glb, .gltf, .obj, .stl, .fbx) from disk,
   * compresses/normalizes it to binary .glb, and persists it locally on this device.
   */
  async importCustomGLB(file: File): Promise<GLBAssetCatalogItem> {
    const MAX_CUSTOM_GLB_BYTES = 25 * 1024 * 1024;
    const MAX_CUSTOM_MESHES = 400;
    const MAX_CUSTOM_VERTICES = 500_000;

    if (file.size > MAX_CUSTOM_GLB_BYTES) {
      throw new Error(`"${file.name}" exceeds the 25 MB custom 3D model limit.`);
    }
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error(`"${file.name}" is empty`);
    }
    if (buffer.byteLength > MAX_CUSTOM_GLB_BYTES) {
      throw new Error(`"${file.name}" exceeds the 25 MB custom 3D model limit.`);
    }

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const headerBytes = new Uint8Array(buffer, 0, Math.min(32, buffer.byteLength));
    const headerText = new TextDecoder().decode(headerBytes).trimStart();
    const isGlbMagic =
      buffer.byteLength >= 4 &&
      headerBytes[0] === 0x67 &&
      headerBytes[1] === 0x6c &&
      headerBytes[2] === 0x54 &&
      headerBytes[3] === 0x46;

    if (!this.ktx2Detected) {
      let probeRenderer: THREE.WebGLRenderer | null = null;
      try {
        probeRenderer = new THREE.WebGLRenderer({ alpha: true });
        this.ensureKtx2Support(probeRenderer);
      } catch {
        // Ignore
      } finally {
        probeRenderer?.forceContextLoss();
        probeRenderer?.dispose();
      }
    }

    let parsed: THREE.Group;

    if (ext === 'obj' && !isGlbMagic) {
      const text = new TextDecoder().decode(buffer);
      parsed = new OBJLoader().parse(text);
    } else if (ext === 'stl' && !isGlbMagic) {
      const geo = new STLLoader().parse(buffer);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.65, metalness: 0.15 }),
      );
      parsed = new THREE.Group();
      parsed.add(mesh);
    } else if (ext === 'fbx' && !isGlbMagic) {
      parsed = new FBXLoader().parse(buffer, '');
    } else {
      if (!isGlbMagic && headerText.startsWith('{')) {
        try {
          const json = JSON.parse(new TextDecoder().decode(buffer)) as {
            buffers?: Array<{ uri?: string }>;
          };
          const hasExternalBin = json.buffers?.some(
            (b) => b.uri && !b.uri.startsWith('data:') && !b.uri.startsWith('blob:'),
          );
          if (hasExternalBin) {
            throw new Error(
              `"${file.name}" needs external .bin files — export as self-contained .glb`,
            );
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('external .bin')) {
            throw err;
          }
        }
      }
      parsed = await this.parseGLBBuffer(buffer);
    }

    let meshCount = 0;
    let totalVertices = 0;
    parsed.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshCount++;
        const mesh = obj as THREE.Mesh;
        totalVertices += mesh.geometry?.getAttribute('position')?.count ?? 0;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (mesh.geometry && !mesh.geometry.getAttribute('normal')) {
          mesh.geometry.computeVertexNormals();
        }
        if (!mesh.material) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xcbd5e1,
            roughness: 0.65,
            metalness: 0.1,
          });
        }
      }
    });
    if (meshCount === 0) {
      throw new Error(`No 3D meshes found in "${file.name}"`);
    }
    if (meshCount > MAX_CUSTOM_MESHES || totalVertices > MAX_CUSTOM_VERTICES) {
      throw new Error(
        `"${file.name}" is too complex (${meshCount} meshes, ${totalVertices.toLocaleString()} vertices). Max is ${MAX_CUSTOM_MESHES} meshes / ${MAX_CUSTOM_VERTICES.toLocaleString()} vertices.`,
      );
    }

    normalizeGroupPivot(parsed);

    // Compact/normalize to binary .glb when converting from OBJ/STL/FBX/JSON glTF or if exported GLB is smaller
    let compactBuffer = buffer;
    try {
      const exported = await this.exportGroupToGLB(parsed);
      if (!isGlbMagic || exported.byteLength < buffer.byteLength) {
        compactBuffer = exported;
      }
    } catch {
      // Keep original binary buffer if exporter fails on an exotic extension
    }

    const box = new THREE.Box3().setFromObject(parsed);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    let defaultScale = 1;
    if (maxDim > 22 || maxDim < 0.8) {
      defaultScale = Number((4.5 / maxDim).toFixed(3));
    }

    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    extractLocalColliders(id, parsed);
    this.templateCache.set(id, parsed);

    const blob = new Blob([compactBuffer], { type: 'model/gltf-binary' });
    const glbUrl = URL.createObjectURL(blob);

    let thumbnailUrl = '';
    const thumbCtx = this.getSharedThumbContext();
    if (thumbCtx) {
      try {
        thumbnailUrl = this.renderModelThumbnail(
          parsed,
          thumbCtx.renderer,
          thumbCtx.scene,
          thumbCtx.camera,
        );
      } catch {
        thumbnailUrl = '';
      }
    }

    const cleanName =
      file.name.replace(/\.(glb|gltf|obj|stl|fbx)$/i, '').slice(0, 24) || 'Custom Model';
    const footprintRadius = Math.max(1.5, (maxDim * defaultScale) / 2);

    await saveStoredCustomGlb({
      id,
      name: cleanName,
      fileName: file.name,
      glbBuffer: compactBuffer,
      thumbnailUrl,
      defaultScale,
      footprintRadius,
      createdAt: Date.now(),
    });

    const item: GLBAssetCatalogItem = {
      id,
      name: cleanName,
      category: 'custom',
      description: 'Device-local compressed custom 3D model',
      fileName: file.name,
      glbBuffer: compactBuffer,
      glbUrl,
      thumbnailUrl,
      defaultScale,
      footprintRadius,
      source: 'custom',
      compressed: true,
      sourceBytes: buffer.byteLength,
      optimizedBytes: compactBuffer.byteLength,
      isCustom: true,
    };

    this.catalog = [item, ...this.catalog];
    return item;
  }

  /**
   * Exports any Three.js Object3D or full scene into a downloadable binary .glb file.
   */
  exportGroupToGLB(target: THREE.Object3D): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      this.exporter.parse(
        target,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            const json = JSON.stringify(result);
            resolve(new TextEncoder().encode(json).buffer);
          }
        },
        (err) => reject(err),
        { binary: true },
      );
    });
  }

  private parseGLBBuffer(buffer: ArrayBuffer, resourcePath = ''): Promise<THREE.Group> {
    return new Promise((resolve, reject) => {
      try {
        this.loader.parse(
          buffer,
          resourcePath,
          (gltf) => {
            const sceneRoot = gltf.scene ?? gltf.scenes?.[0];
            if (!sceneRoot) {
              reject(new Error('No 3D scene found inside GLB/GLTF'));
              return;
            }
            const root = new THREE.Group();
            root.add(sceneRoot);
            root.traverse((obj) => {
              if ((obj as THREE.Mesh).isMesh) {
                const mesh = obj as THREE.Mesh;
                mesh.castShadow = true;
                mesh.receiveShadow = true;
              }
            });
            normalizeGroupPivot(root);
            resolve(root);
          },
          (error) => reject(error),
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  private renderModelThumbnail(
    model: THREE.Group,
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): string {
    const clone = model.clone(true);
    scene.add(clone);

    const box = new THREE.Box3().setFromObject(clone);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 1.65;

    camera.position.set(center.x + dist * 0.72, center.y + dist * 0.52, center.z + dist * 0.82);
    camera.lookAt(center);
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    scene.remove(clone);
    return dataUrl;
  }
}

export const glbFactory = new GLBAssetFactory();

