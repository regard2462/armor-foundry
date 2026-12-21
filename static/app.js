import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

import { parseDagorGrpBuffer } from './parsers/dagor_grp.js';
import { parseWotPackageOrPrimitive } from './parsers/wot_primitives.js';
import { parseDcsEdmBuffer } from './parsers/dcs_edm.js';
import { exportSceneClientSide } from './parsers/stl_exporter_browser.js';
import { buildCatalogItems, scanDirectoryHandle, sourcesFromDrop, sourcesFromFileList } from './catalog.js';
import { t, getLang, setLang, applyI18nToDOM } from './i18n.js';

// =============================================================================
// Constants & State
// =============================================================================

const PAINT_HEX = {
  dunkelgelb: 0xb09f72,
  panzergrau: 0x5c6368,
  olive_drab: 0x68704e,
  soviet_4bo: 0x596c45,
  nato_green: 0x52624a,
  desert_tan: 0xc4ae86,
  winter_white: 0xd6d9d6,
  primer_red: 0x844438,
};

function getCatLabel(cat) {
  return t(`cat_${cat}`) || cat;
}

const NATION_MAP = {
  germ: 'DE', ger: 'DE', us: 'US', usa: 'US', ussr: 'USSR', uk: 'UK',
  jp: 'JP', cn: 'CN', it: 'IT', fr: 'FR', sw: 'SE', se: 'SE', il: 'IL',
};

const NATION_PAINT = {
  DE: 'dunkelgelb', US: 'olive_drab', USSR: 'soviet_4bo', UK: 'olive_drab',
  JP: 'olive_drab', CN: 'soviet_4bo', FR: 'nato_green', IT: 'desert_tan',
  SE: 'nato_green', IL: 'desert_tan',
};

const state = {
  hasBackend: false,       // true when running via Flask locally; false on GitHub Pages!
  hasHqTextures: false,
  lastLoadMs: 0,
  vehicles: [],            // unified list of server + browser-local + dropped models
  activeCategory: 'tanks', // tanks | aircrafts | ships | community
  activeNation: 'ALL',
  searchQuery: '',
  currentVehicle: null,
  currentHeader: null,
  currentLod: 0,
  currentVariant: '',
  shaderMode: 'textured',
  sharpEdges: false,
  usePhysTracks: false,
  paintId: 'auto',
  exportFormat: 'stl',     // stl | split_zip | obj
  scaleMode: 'ratio',      // ratio | length
  scaleRatio: 72,
  targetLengthMm: 160,
  showBuildPlate: false,
  hiddenParts: new Set(),

  // Articulation state
  rigEnabled: true,
  turretEnabled: true,
  gunEnabled: true,
  wheelsEnabled: true,
  turretYaw: new Map(), // skeleton node -> degrees
  gunPitch: new Map(),
  turretChoice: 'all', // or the skeleton node of one turret
  turretList: [],
  wheelSpinDeg: 0,
  autoTurret: false,
  autoWheels: false,

  // Three.js scene references
  skelGroups: [],
  skelBaseMatrices: [],
  skelSigns: [],
  rigNodes: { turret: [], gun: [], wheel: [] },
  partEntries: new Map(),
  loadedTextures: {},
  texturedMaterials: {},
  descMaterials: new Map(),     // mat_key -> THREE.MeshStandardMaterial (from dynModelDesc.bin!)
  embeddedMaterials: new Map(), // original materials from GLB/3MF
};

// =============================================================================
// DOM References
// =============================================================================

const $ = (id) => document.getElementById(id);
const els = {
  fileImportInput: $('fileImportInput'),
  dirImportInput: $('dirImportInput'),
  serverPathBar: $('serverPathBar'),
  browserModeBar: $('browserModeBar'),
  btnPickBrowserFolder: $('btnPickBrowserFolder'),
  btnPickBrowserFiles: $('btnPickBrowserFiles'),
  btnCommunityModal: $('btnCommunityModal'),
  communityModal: $('communityModal'),
  btnCloseCommunity: $('btnCloseCommunity'),
  btnModalImportFile: $('btnModalImportFile'),
  btnModalImportDir: $('btnModalImportDir'),
  btnImportFile: $('btnImportFile'),
  btnWelcomeImport: $('btnWelcomeImport'),
  btnWelcomeCommunity: $('btnWelcomeCommunity'),
  dropOverlay: $('dropOverlay'),
  statusDot: $('statusDot'),
  gamePathInput: $('gamePathInput'),
  btnApplyPath: $('btnApplyPath'),
  btnBrowseFolder: $('btnBrowseFolder'),
  statTexQuality: $('statTexQuality'),
  statVehicleCount: $('statVehicleCount'),
  langToggle: $('langToggle'),
  categoryTabs: $('categoryTabs'),
  filteredCount: $('filteredCount'),
  vehicleSearch: $('vehicleSearch'),
  nationFilters: $('nationFilters'),
  vehicleList: $('vehicleList'),
  viewportWrap: $('viewportWrap'),
  viewport3d: $('viewport3d'),
  loadingOverlay: $('loadingOverlay'),
  loadingText: $('loadingText'),
  welcomeOverlay: $('welcomeOverlay'),
  vpTitleBar: $('vpTitleBar'),
  vpVehicleName: $('vpVehicleName'),
  vpVehicleMeta: $('vpVehicleMeta'),
  vpPaintBar: $('vpPaintBar'),
  paintSwatches: $('paintSwatches'),
  btnSharpEdges: $('btnSharpEdges'),
  btnPhysTracks: $('btnPhysTracks'),
  lodSelect: $('lodSelect'),
  variantSelect: $('variantSelect'),
  btnBuildPlate: $('btnBuildPlate'),
  vpTurretDiv: $('vpTurretDiv'),
  vpTurretQuick: $('vpTurretQuick'),
  quickTurretYaw: $('quickTurretYaw'),
  quickTurretVal: $('quickTurretVal'),
  rightTabs: $('rightTabs'),
  formatToggle: $('formatToggle'),
  splitHint: $('splitHint'),
  kitHint: $('kitHint'),
  glbHint: $('glbHint'),
  kitOptionsBox: $('kitOptionsBox'),
  chkSolidify: $('chkSolidify'),
  solidifyMmInput: $('solidifyMmInput'),
  chkFlatTracks: $('chkFlatTracks'),
  chkTiltBarrel: $('chkTiltBarrel'),
  scaleModeToggle: $('scaleModeToggle'),
  ratioRow: $('ratioRow'),
  lengthRow: $('lengthRow'),
  scalePresets: $('scalePresets'),
  targetLengthRange: $('targetLengthRange'),
  targetLengthInput: $('targetLengthInput'),
  dimL: $('dimL'),
  dimW: $('dimW'),
  dimH: $('dimH'),
  printWarning: $('printWarning'),
  chkZUp: $('chkZUp'),
  chkGround: $('chkGround'),
  chkApplyPose: $('chkApplyPose'),
  btnHideFragileQuick: $('btnHideFragileQuick'),
  btnToggleTracksQuick: $('btnToggleTracksQuick'),
  btnToggleWeaponsQuick: $('btnToggleWeaponsQuick'),
  btnExport: $('btnExport'),
  btnExportLabel: $('btnExportLabel'),
  rigSummary: $('rigSummary'),
  chkRigEnabled: $('chkRigEnabled'),
  rigControlsBody: $('rigControlsBody'),
  chkTurretEnabled: $('chkTurretEnabled'),
  turretSelect: $('turretSelect'),
  quickTurretSelect: $('quickTurretSelect'),
  turretSelectCard: $('turretSelectCard'),
  sliderTurretYaw: $('sliderTurretYaw'),
  valTurretYaw: $('valTurretYaw'),
  chkAutoTurret: $('chkAutoTurret'),
  chkGunEnabled: $('chkGunEnabled'),
  sliderGunPitch: $('sliderGunPitch'),
  valGunPitch: $('valGunPitch'),
  chkWheelsEnabled: $('chkWheelsEnabled'),
  sliderWheelSpin: $('sliderWheelSpin'),
  valWheelSpin: $('valWheelSpin'),
  chkAutoWheels: $('chkAutoWheels'),
  btnResetPose: $('btnResetPose'),
  partsCount: $('partsCount'),
  partSearch: $('partSearch'),
  partsList: $('partsList'),
  btnPartsAll: $('btnPartsAll'),
  btnPartsNone: $('btnPartsNone'),
  btnToggleTracks: $('btnToggleTracks'),
  btnToggleWeapons: $('btnToggleWeapons'),
  btnHideFragile: $('btnHideFragile'),
  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.style.borderColor = isError ? '#ef4444' : '#f59e0b';
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 4200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatNameFromFile(fname) {
  const stem = fname.replace(/\.(primitives_processed|primitives|grp|glb|gltf|obj|stl|3mf|pkg|edm)$/i, '');
  const parts = stem.split(/[_\-\s]+/).filter(Boolean);
  let nation = 'MOD';
  let rest = parts;
  if (parts.length && NATION_MAP[parts[0].toLowerCase()]) {
    nation = NATION_MAP[parts[0].toLowerCase()];
    rest = parts.slice(1);
  }
  const nice = rest.map((p) => {
    const low = p.toLowerCase();
    if (low === 'pzkpfw') return 'Pz.Kpfw.';
    if (low === 'ausf') return 'Ausf.';
    if (low === 'sdkfz') return 'Sd.Kfz.';
    if (/^[a-z]?\d+[a-z\d]*$/i.test(low)) return p.toUpperCase();
    return p.charAt(0).toUpperCase() + p.slice(1);
  }).join(' ') || stem;
  return { name: nice, nation, default_paint: NATION_PAINT[nation] || 'dunkelgelb' };
}

// =============================================================================
// Three.js Scene Setup
// =============================================================================

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 800);
camera.position.set(8.5, 4.8, 8.5);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
els.viewport3d.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.98;
controls.minDistance = 0.5;
controls.maxDistance = 450;

scene.add(new THREE.HemisphereLight(0xe0ecff, 0x64748b, 1.05));

const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.25);
keyLight.position.set(14, 22, 14);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 120;
const sc = 16;
keyLight.shadow.camera.left = -sc; keyLight.shadow.camera.right = sc;
keyLight.shadow.camera.top = sc; keyLight.shadow.camera.bottom = -sc;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.95);
fillLight.position.set(-14, 10, -10);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xfbbf24, 0.65);
rimLight.position.set(0, 8, -18);
scene.add(rimLight);

const underLight = new THREE.DirectionalLight(0xcbd5e1, 1.65);
underLight.position.set(6, -16, 8);
scene.add(underLight);

scene.add(new THREE.GridHelper(32, 32, 0x334155, 0x1e293b));
const shadowFloor = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 60),
  new THREE.ShadowMaterial({ opacity: 0.36 })
);
shadowFloor.rotation.x = -Math.PI / 2;
shadowFloor.position.y = -0.002;
shadowFloor.receiveShadow = true;
scene.add(shadowFloor);

const buildPlateGroup = new THREE.Group();
buildPlateGroup.visible = false;
const plateMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.14, side: THREE.DoubleSide })
);
plateMesh.rotation.x = -Math.PI / 2;
plateMesh.position.y = 0.004;
buildPlateGroup.add(plateMesh);
const plateBorder = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 0.008, 1)),
  new THREE.LineBasicMaterial({ color: 0xf59e0b })
);
plateBorder.position.y = 0.004;
buildPlateGroup.add(plateBorder);
scene.add(buildPlateGroup);

const vehicleRoot = new THREE.Group();
scene.add(vehicleRoot);

const sharedMaterials = {
  clay: new THREE.MeshStandardMaterial({ color: 0xd8d5cf, roughness: 0.68, metalness: 0.05, side: THREE.DoubleSide }),
  metal: new THREE.MeshStandardMaterial({ color: 0x6f7b6c, roughness: 0.4, metalness: 0.58, side: THREE.DoubleSide }),
  wireframe: new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true }),
  normals: new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }),
};

const texLoader = new THREE.TextureLoader();

function buildTexturedMaterials(paintId) {
  for (const m of Object.values(state.texturedMaterials)) m.dispose();
  const baseHex = PAINT_HEX[paintId] || PAINT_HEX.dunkelgelb;
  const flat = state.sharpEdges;

  state.texturedMaterials = {
    hull: new THREE.MeshStandardMaterial({ color: baseHex, roughness: 0.62, metalness: 0.18, side: THREE.DoubleSide, flatShading: flat }),
    turret: new THREE.MeshStandardMaterial({ color: baseHex, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide, flatShading: flat }),
    gun: new THREE.MeshStandardMaterial({ color: 0x4b5156, roughness: 0.46, metalness: 0.52, side: THREE.DoubleSide, flatShading: flat }),
    track: new THREE.MeshStandardMaterial({ color: 0x524c44, roughness: 0.65, metalness: 0.52, side: THREE.DoubleSide, flatShading: flat }),
    wheel: new THREE.MeshStandardMaterial({ color: 0x3b3e42, roughness: 0.72, metalness: 0.28, side: THREE.DoubleSide, flatShading: flat }),
    optic: new THREE.MeshStandardMaterial({ color: 0x1a2d3d, roughness: 0.14, metalness: 0.65, transparent: true, opacity: 0.82, side: THREE.DoubleSide, flatShading: flat }),
    decor: new THREE.MeshStandardMaterial({ color: 0x5c5346, roughness: 0.75, metalness: 0.3, side: THREE.DoubleSide, flatShading: flat }),
  };
}

function loadServerTextures(vehicle, parsed, paintId) {
  for (const t of Object.values(state.loadedTextures)) t.dispose();
  for (const m of state.descMaterials.values()) m.dispose();
  state.loadedTextures = {};
  state.descMaterials.clear();

  buildTexturedMaterials(paintId === 'auto' ? (vehicle.default_paint === 'auto' ? 'dunkelgelb' : vehicle.default_paint) : paintId);

  const matsTable = parsed?.materials || {};
  const hasDescMats = state.hasBackend && vehicle.source === 'server' && vehicle.category !== 'community' && Object.keys(matsTable).length > 0;

  if (hasDescMats) {
    const flat = state.sharpEdges;
    for (const [matKey, info] of Object.entries(matsTable)) {
      const clsLow = (info.cls || '').toLowerCase();
      if (AUTO_HIDE_MAT_CLS_REGEX.test(clsLow) || AUTO_HIDE_TEX_REGEX.test(info.t0 || '')) continue;
      let mat;
      if (clsLow.includes('glass')) {
        mat = new THREE.MeshStandardMaterial({
          color: 0x162636,
          roughness: 0.12,
          metalness: 0.7,
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          flatShading: flat,
        });
      } else if (clsLow.includes('chrome') && !info.t0) {
        mat = new THREE.MeshStandardMaterial({
          color: 0x5c646b,
          roughness: 0.28,
          metalness: 0.85,
          side: THREE.DoubleSide,
          flatShading: flat,
        });
      } else {
        const isTrack = (info.t0 || '').toLowerCase().includes('track');
        const isAirSkin = clsLow.includes('chrome');
        const isAlphaBlend = clsLow.includes('alpha_blend');
        mat = new THREE.MeshStandardMaterial({
          color: isTrack ? 0x5c5750 : (isAirSkin ? 0x9aa3ab : (PAINT_HEX[paintId] || 0xb0a896)),
          roughness: isTrack ? 0.65 : (isAirSkin ? 0.44 : 0.6),
          metalness: isTrack ? 0.55 : (isAirSkin ? 0.24 : 0.22),
          side: THREE.DoubleSide,
          flatShading: flat,
        });
        if (info.atest) {
          mat.alphaTest = 0.48;
        } else if (isAlphaBlend) {
          mat.transparent = true;
          mat.depthWrite = false;
          mat.alphaTest = 0.08;
        }
        if (info.t0) {
          const qs = new URLSearchParams({
            t0: info.t0 || '',
            t1: info.t1 || '',
            t3: info.t3 || '',
            cls: info.cls || '',
            atest: info.atest ? '1' : '0',
            paint: paintId,
          });
          const url = `./api/vehicle/${encodeURIComponent(vehicle.category)}/${encodeURIComponent(vehicle.file)}/mat-texture?${qs}`;
          texLoader.load(
            url,
            (tex) => {
              if (state.currentVehicle !== vehicle || state.descMaterials.get(matKey) !== mat || state.paintId !== paintId) {
                tex.dispose();
                return;
              }
              tex.colorSpace = THREE.SRGBColorSpace;
              tex.wrapS = THREE.RepeatWrapping;
              tex.wrapT = THREE.RepeatWrapping;
              tex.flipY = false;
              tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
              state.loadedTextures[matKey] = tex;
              mat.color.setHex(0xffffff);
              mat.map = tex;
              if (info.atest) {
                mat.alphaTest = 0.48;
                mat.transparent = false;
              } else if (isAlphaBlend) {
                mat.transparent = true;
                mat.depthWrite = false;
                mat.alphaTest = 0.08;
              }
              mat.needsUpdate = true;
            },
            undefined,
            () => {}
          );
        }
      }
      state.descMaterials.set(matKey, mat);
    }
  }

  applyActiveMaterials();
}

function applyActiveMaterials() {
  const flat = state.sharpEdges;
  sharedMaterials.clay.flatShading = flat; sharedMaterials.clay.needsUpdate = true;
  sharedMaterials.metal.flatShading = flat; sharedMaterials.metal.needsUpdate = true;
  sharedMaterials.normals.flatShading = flat; sharedMaterials.normals.needsUpdate = true;
  for (const m of Object.values(state.texturedMaterials)) { m.flatShading = flat; m.needsUpdate = true; }
  for (const m of state.descMaterials.values()) { m.flatShading = flat; m.needsUpdate = true; }

  for (const [name, entry] of state.partEntries.entries()) {
    if (state.shaderMode === 'textured') {
      const emb = state.embeddedMaterials.get(name);
      const descMat = entry.matKey ? state.descMaterials.get(entry.matKey) : null;
      if (emb) {
        emb.flatShading = flat; emb.needsUpdate = true;
        entry.mesh.material = emb;
      } else if (descMat) {
        entry.mesh.material = descMat;
      } else {
        entry.mesh.material = state.texturedMaterials[entry.category] || state.texturedMaterials.hull;
      }
    } else {
      entry.mesh.material = sharedMaterials[state.shaderMode];
    }
  }
  els.vpPaintBar.classList.toggle('hidden', state.shaderMode !== 'textured' || !state.currentVehicle);
}

// =============================================================================
// Articulation / Pose Updates
// =============================================================================

const _tmpRot = new THREE.Matrix4();
const _tmpMat = new THREE.Matrix4();

/**
 * Rotation direction of every node, from its whole parent chain: skeletons are mirrored, sometimes in
 * the root and sometimes in the turret itself, so the local matrix alone does not tell.
 */
function computeRigSigns() {
  const world = [];
  const bindWorld = (i) => {
    if (!world[i]) {
      const p = state.skelGroups.indexOf(state.skelGroups[i].parent);
      world[i] = state.skelBaseMatrices[i].clone();
      if (p >= 0) world[i].premultiply(bindWorld(p));
    }
    return world[i];
  };
  state.skelSigns = state.skelGroups.map((_, i) => {
    const m = bindWorld(i);
    const yaw = m.determinant() < 0 ? -1 : 1;
    return { yaw, wheel: m.elements[10] < 0 ? -yaw : yaw };
  });
}

function applyRigPose() {
  if (!state.skelGroups.length) return;
  const active = state.rigEnabled;
  const angle = (on, map, i) => (active && on ? THREE.MathUtils.degToRad(map.get(i) || 0) : 0);
  const wheelSpinRad = active && state.wheelsEnabled ? THREE.MathUtils.degToRad(-state.wheelSpinDeg) : 0;

  const wheelSet = new Set(state.rigNodes.wheel || []);

  for (let i = 0; i < state.skelGroups.length; i++) {
    const grp = state.skelGroups[i];
    const base = state.skelBaseMatrices[i];
    if (!grp || !base) continue;

    _tmpMat.copy(base);
    const sign = state.skelSigns[i] || { yaw: 1, wheel: 1 };
    const turretYawRad = angle(state.turretEnabled, state.turretYaw, i);
    const gunPitchRad = angle(state.gunEnabled, state.gunPitch, i);
    if (Math.abs(turretYawRad) > 1e-6) {
      _tmpRot.makeRotationY(turretYawRad * sign.yaw);
      _tmpMat.multiply(_tmpRot);
    }
    if (Math.abs(gunPitchRad) > 1e-6) {
      _tmpRot.makeRotationZ(gunPitchRad);
      _tmpMat.multiply(_tmpRot);
    }
    if (wheelSet.has(i) && Math.abs(wheelSpinRad) > 1e-6) {
      _tmpRot.makeRotationZ(wheelSpinRad * sign.wheel);
      _tmpMat.multiply(_tmpRot);
    }

    grp.matrixAutoUpdate = false;
    grp.matrix.copy(_tmpMat);
    grp.matrixWorldNeedsUpdate = true;
  }
}

/** Nearest turret that carries this skeleton node (or the node itself), -1 if there is none. */
function turretOfNode(i, turrets) {
  for (let k = 0; i >= 0 && k < 64; k++) {
    if (turrets.includes(i)) return i;
    i = state.skelGroups.indexOf(state.skelGroups[i].parent);
  }
  return -1;
}

const allTurrets = () => [...(state.rigNodes.turret || []), ...(state.rigNodes.turret_sub || [])];
// Turrets on top of another one turn along with it anyway
const chosenTurrets = () => (state.turretChoice === 'all' ? state.rigNodes.turret || [] : [state.turretChoice]);
const chosenGuns = () => (state.rigNodes.gun || [])
  .filter((g) => state.turretChoice === 'all' || turretOfNode(g, allTurrets()) === state.turretChoice);

/** Sliders and numbers follow the chosen turret; "…" if several differ. */
function showChosenPose() {
  const show = (nodes, map, sliders, labels) => {
    const values = [...new Set(nodes.map((i) => map.get(i) || 0))];
    for (const s of sliders) s.value = String(values.length === 1 ? values[0] : 0);
    for (const l of labels) l.textContent = values.length > 1 ? '…' : `${values[0] || 0}°`;
  };
  show(chosenTurrets(), state.turretYaw, [els.sliderTurretYaw, els.quickTurretYaw], [els.valTurretYaw, els.quickTurretVal]);
  const guns = chosenGuns();
  show(guns, state.gunPitch, [els.sliderGunPitch], [els.valGunPitch]);
  els.sliderGunPitch.disabled = !state.gunEnabled || !guns.length;
}

/** List the turrets of the model, largest first, each with its place on the vehicle. */
function findTurrets() {
  const saved = state.rigEnabled;
  state.rigEnabled = false;
  applyRigPose();
  vehicleRoot.updateMatrixWorld(true);
  const turrets = allTurrets();
  const boxes = new Map(turrets.map((i) => [i, new THREE.Box3()]));
  const whole = new THREE.Box3();
  for (const [name, entry] of state.partEntries) {
    if (state.hiddenParts.has(name)) continue;
    const box = new THREE.Box3().setFromObject(entry.mesh);
    whole.union(box);
    if (entry.skinned) continue;
    const i = turretOfNode(state.skelGroups.indexOf(entry.mesh.parent), turrets);
    if (i >= 0) boxes.get(i).union(box);
  }
  const size = whole.getSize(new THREE.Vector3()), centre = whole.getCenter(new THREE.Vector3());
  state.turretList = turrets.filter((i) => !boxes.get(i).isEmpty()).map((i) => {
    const s = boxes.get(i).getSize(new THREE.Vector3());
    const p = new THREE.Vector3().setFromMatrixPosition(state.skelGroups[i].matrixWorld).sub(centre);
    const place = [];
    if (Math.abs(p.x) > size.x * 0.08) place.push(p.x > 0 ? 'pos_front' : 'pos_rear');
    if (Math.abs(p.z) > size.z * 0.08) place.push(p.z > 0 ? 'pos_right' : 'pos_left');
    return { idx: i, volume: s.x * s.y * s.z, place };
  }).sort((a, b) => b.volume - a.volume);
  state.rigEnabled = saved;
  applyRigPose();
  const several = state.turretList.length > 1;
  if (!several) state.turretChoice = 'all';
  else if (!state.turretList.some((x) => x.idx === state.turretChoice)) state.turretChoice = state.turretList[0].idx;
}

function renderTurretChoice() {
  const several = state.turretList.length > 1;
  els.turretSelectCard.classList.toggle('hidden', !several);
  els.quickTurretSelect.classList.toggle('hidden', !several);
  for (const sel of [els.turretSelect, els.quickTurretSelect]) {
    sel.innerHTML = '';
    state.turretList.forEach((x, n) => {
      const place = x.place.map((k) => t(k)).join(' ');
      const label = n === 0 ? t('turret_main') : t('turret_n', { n: n + 1 }) + (place ? ` (${place})` : '');
      sel.appendChild(new Option(label, String(x.idx)));
    });
    sel.appendChild(new Option(t('turret_all'), 'all'));
    sel.value = String(state.turretChoice);
  }
  showChosenPose();
}

const clock = new THREE.Clock();
let turretAnimTime = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  let poseDirty = false;
  if (state.rigEnabled && state.currentVehicle) {
    if (state.autoTurret && state.turretEnabled) {
      turretAnimTime += dt;
      const deg = Math.round(Math.sin(turretAnimTime * 0.7) * 55);
      for (const i of chosenTurrets()) state.turretYaw.set(i, deg);
      showChosenPose();
      poseDirty = true;
    }
    if (state.autoWheels && state.wheelsEnabled) {
      state.wheelSpinDeg = (state.wheelSpinDeg + dt * 150) % 360;
      els.sliderWheelSpin.value = String(Math.round(state.wheelSpinDeg));
      els.valWheelSpin.textContent = `${Math.round(state.wheelSpinDeg)}°`;
      poseDirty = true;
    }
  }
  if (poseDirty) applyRigPose();
  controls.update();
  renderer.render(scene, camera);
}

function resizeViewport() {
  const w = els.viewport3d.clientWidth;
  const h = els.viewport3d.clientHeight;
  if (w > 0 && h > 0) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
}
window.addEventListener('resize', resizeViewport);
resizeViewport();
animate();

// =============================================================================
// Dual-Mode Boot (Local Server vs Pure Browser / GitHub Pages)
// =============================================================================

function updateHeaderStatsText() {
  els.statVehicleCount.textContent = t('models_count', { count: state.vehicles.length });
  if (state.hasBackend) {
    els.statTexQuality.textContent = state.hasHqTextures ? t('tex_hq') : t('tex_base');
  } else {
    els.statTexQuality.textContent = t('tex_wasm');
  }
}

function updateExportButtonLabel() {
  if (state.exportFormat === 'kit_zip') els.btnExportLabel.textContent = t('export_btn_kit');
  else if (state.exportFormat === 'split_zip') els.btnExportLabel.textContent = t('export_btn_split');
  else if (state.exportFormat === 'glb') els.btnExportLabel.textContent = t('export_btn_glb');
  else if (state.exportFormat === 'obj') els.btnExportLabel.textContent = t('export_btn_obj');
  else els.btnExportLabel.textContent = t('export_btn_stl');
}

function refreshDynamicI18n() {
  applyI18nToDOM();
  updateHeaderStatsText();
  updateExportButtonLabel();
  if (state.vehicles.length || state.hasBackend) renderCatalog();
  else els.vehicleList.innerHTML = `<div class="empty-hint">${t('empty_browser_mode')}</div>`;
  if (state.currentVehicle && state.currentHeader) {
    updateViewportHud(state.currentVehicle, state.currentHeader, state.lastLoadMs);
    populateLodAndVariant(state.currentHeader);
    updateRigSummary();
    renderPartsList();
  } else {
    els.rigSummary.textContent = t('rig_none');
  }
}

// Demo models: Spring:1944 (CC BY-NC 3.0), see static/examples/CREDITS.txt
const DEMO_MODELS = [
  { file: 'tiger-i.glb', name: 'Tiger I (Demo)', nation: 'DE' },
  { file: 'panther.glb', name: 'Panther (Demo)', nation: 'DE' },
  { file: 't-34-85.glb', name: 'T-34-85 (Demo)', nation: 'USSR' },
  { file: 'm4a4-sherman.glb', name: 'M4A4 Sherman (Demo)', nation: 'US' },
].map((d) => ({ ...d, category: 'tanks', format: 'glb', source: 'browser', default_paint: 'auto', url: `./examples/${d.file}` }));

async function bootApp() {
  state.vehicles = [...state.vehicles.filter((v) => !DEMO_MODELS.includes(v)), ...DEMO_MODELS];
  applyI18nToDOM();
  updateExportButtonLabel();
  try {
    const res = await fetch('./api/config', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data && data.mode === 'local_server') {
        state.hasBackend = true;
        state.hasHqTextures = !!data.has_hq_textures;
        els.serverPathBar.classList.remove('hidden');
        els.browserModeBar.classList.add('hidden');
        els.gamePathInput.value = data.game_path || '';
        els.statusDot.classList.toggle('ok', !!data.ok);
        els.statVehicleCount.textContent = t('models_count', { count: data.vehicle_count || 0 });
        els.statTexQuality.textContent = state.hasHqTextures ? t('tex_hq') : t('tex_base');
        if (data.ok) await loadServerCatalog();
        else {
          renderCatalog();
          showToast(t('empty_link_folder'));
        }
        return;
      }
    }
  } catch (_) {
    // No backend -> Pure Browser / GitHub Pages mode!
  }

  // Browser-only standalone mode (GitHub Pages!)
  state.hasBackend = false;
  els.serverPathBar.classList.add('hidden');
  els.browserModeBar.classList.remove('hidden');
  updateHeaderStatsText();
  renderCatalog();
}

async function loadServerCatalog() {
  els.vehicleList.innerHTML = `<div class="empty-hint">${t('loading_catalog')}</div>`;
  const res = await fetch('./api/vehicles');
  const data = await res.json();
  const browserDropped = state.vehicles.filter((v) => v.source === 'browser');
  const serverItems = (data.vehicles || []).map((v) => ({ ...v, source: 'server' }));
  state.vehicles = [...serverItems, ...browserDropped];
  updateHeaderStatsText();
  renderCatalog();
}

async function applyServerPath(newPath) {
  const res = await fetch('./api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game_path: newPath }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    showToast(data.error || t('toast_invalid_folder'), true);
    els.statusDot.classList.remove('ok');
    return;
  }
  state.hasHqTextures = !!data.has_hq_textures;
  els.gamePathInput.value = data.game_path;
  els.statusDot.classList.add('ok');
  updateHeaderStatsText();
  showToast(t('toast_linked', { count: data.vehicle_count }));
  await loadServerCatalog();
}

async function browseServerFolder() {
  els.btnBrowseFolder.disabled = true;
  try {
    const res = await fetch('./api/browse-folder', { method: 'POST' });
    const data = await res.json();
    if (data.cancelled) return;
    if (!res.ok || !data.ok) {
      showToast(data.error || t('toast_invalid_folder'), true);
      return;
    }
    await bootApp();
    showToast(t('toast_linked_loaded', { count: data.vehicle_count }));
  } finally {
    els.btnBrowseFolder.disabled = false;
  }
}

// =============================================================================
// Browser Directory Picker & File Import (GitHub Pages & Drag-and-Drop!)
// =============================================================================

async function pickBrowserDirectory() {
  if (!('showDirectoryPicker' in window)) {
    els.dirImportInput.click(); // Firefox / Safari
    return;
  }
  let dirHandle;
  try {
    dirHandle = await window.showDirectoryPicker({ mode: 'read' });
  } catch (err) {
    // Chrome refuses folders below "Program Files" (the Steam default) and then only reports a cancel
    if (err.name === 'AbortError') showToast(t('toast_folder_blocked'));
    else els.dirImportInput.click();
    return;
  }
  await importSources(() => scanDirectoryHandle(dirHandle));
}

const vehicleKey = (v) => `${v.source}|${v.category}|${v.relDir || ''}|${v.file}|${v.default_variant || ''}`;

/** Add files or folders to the catalog. A single file is opened right away. */
async function importSources(getSources) {
  els.loadingText.textContent = t('scanning_folder');
  els.loadingOverlay.classList.remove('hidden');
  let items = [];
  let isFolder = false;
  try {
    const sources = await getSources();
    isFolder = sources.some((s) => s.relDir);
    items = await buildCatalogItems(sources, formatNameFromFile);
  } catch (err) {
    console.error(err);
    showToast(t('toast_error', { msg: err.message }), true);
    return;
  } finally {
    els.loadingOverlay.classList.add('hidden');
  }
  if (!items.length) {
    showToast(t(isFolder ? 'toast_no_supported_folder' : 'toast_no_supported_files'), true);
    return;
  }

  if (isFolder) items.sort((a, b) => a.name.localeCompare(b.name));
  const newKeys = new Set(items.map(vehicleKey));
  state.vehicles = [...items, ...state.vehicles.filter((v) => !newKeys.has(vehicleKey(v)))];
  updateHeaderStatsText();
  // A leftover filter must not hide what was just added
  state.searchQuery = '';
  els.vehicleSearch.value = '';
  setActiveNation('ALL');
  setActiveCategory(['tanks', 'aircrafts', 'helicopters', 'ships', 'community'].find((c) => items.some((i) => i.category === c)));
  showToast(t(isFolder ? 'toast_browser_linked' : 'toast_files_loaded', { count: items.length }));
  if (items.length === 1) await selectVehicle(items[0]);
}

function setActiveNation(nation) {
  state.activeNation = nation;
  els.nationFilters.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.nation === nation));
}

function setActiveCategory(cat) {
  state.activeCategory = cat;
  els.categoryTabs.querySelectorAll('.cat-tab').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  renderCatalog();
}

function renderCatalog() {
  const q = state.searchQuery.trim().toLowerCase();
  const nat = state.activeNation;
  const cat = state.activeCategory;

  const filtered = state.vehicles.filter((v) => {
    if (v.category !== cat) return false;
    if (nat !== 'ALL' && v.nation !== nat) return false;
    if (q && !v.name.toLowerCase().includes(q) && !v.file.toLowerCase().includes(q) && !(v.default_variant || '').toLowerCase().includes(q)) return false;
    return true;
  });

  els.filteredCount.textContent = filtered.length;
  if (!filtered.length) {
    if (cat === 'community') {
      els.vehicleList.innerHTML = `<div class="empty-hint">${t('empty_community')}</div>`;
    } else {
      els.vehicleList.innerHTML = `<div class="empty-hint">${t('empty_category')}</div>`;
    }
    return;
  }

  const frag = document.createDocumentFragment();
  for (const v of filtered) {
    const div = document.createElement('div');
    const isActive = !!state.currentVehicle && vehicleKey(state.currentVehicle) === vehicleKey(v);
    div.className = 'vehicle-item' + (isActive ? ' active' : '');
    const fmtTag = v.format && v.format !== 'grp' ? v.format.toUpperCase() : v.nation;
    const subFile = v.default_variant || v.file;
    div.innerHTML = `
      <div class="vehicle-item-main">
        <div class="vehicle-item-name">${escapeHtml(v.name)}</div>
        <div class="vehicle-item-file">${escapeHtml(subFile)}</div>
      </div>
      <span class="nation-tag">${escapeHtml(fmtTag)}</span>
    `;
    div.addEventListener('click', () => selectVehicle(v, 0, v.default_variant || ''));
    frag.appendChild(div);
  }
  els.vehicleList.innerHTML = '';
  els.vehicleList.appendChild(frag);
}

// =============================================================================
// Universal 3D Model Loading (Server Binary / WASM GRP / WoT / DCS / GLB / OBJ / STL / 3MF)
// =============================================================================

function clearScene() {
  for (const entry of state.partEntries.values()) entry.mesh.geometry.dispose();
  for (const m of state.embeddedMaterials.values()) m.dispose?.();
  vehicleRoot.clear();
  state.partEntries.clear();
  state.embeddedMaterials.clear();
  state.skelGroups = [];
  state.skelBaseMatrices = [];
  state.skelSigns = [];
  state.turretList = [];
  state.rigNodes = { turret: [], gun: [], wheel: [] };
}

function resetPoseValues() {
  state.turretYaw.clear(); state.gunPitch.clear(); state.wheelSpinDeg = 0;
  state.autoTurret = false; state.autoWheels = false;
  showChosenPose();
  els.sliderWheelSpin.value = '0'; els.valWheelSpin.textContent = '0°';
  els.chkAutoTurret.checked = false; els.chkAutoWheels.checked = false;
}

async function getBrowserArrayBuffer(vehicle) {
  if (vehicle.getFile) {
    const f = await vehicle.getFile();
    // .grp archives can be hundreds of MB: the parser reads just the parts it needs
    return vehicle.format === 'grp' ? f : await f.arrayBuffer();
  }
  if (vehicle.url) {
    const r = await fetch(vehicle.url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.arrayBuffer();
  }
  if (vehicle.source === 'server' && vehicle.category === 'community') {
    const r = await fetch(`./api/community/${encodeURIComponent(vehicle.file)}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.arrayBuffer();
  }
  throw new Error(t('err_file_access'));
}

async function parseStandard3DObject(arrayBuffer, filename, ext) {
  let rootObj = null;
  if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    const gltf = await new Promise((res, rej) => loader.parse(arrayBuffer, '', res, rej));
    rootObj = gltf.scene;
  } else if (ext === 'obj') {
    const text = new TextDecoder('utf-8').decode(arrayBuffer);
    rootObj = new OBJLoader().parse(text);
  } else if (ext === 'stl') {
    const geom = new STLLoader().parse(arrayBuffer);
    rootObj = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: 0xb09f72 }));
    rootObj.name = filename.replace(/\.stl$/i, '');
  } else if (ext === '3mf') {
    rootObj = new ThreeMFLoader().parse(arrayBuffer);
  } else {
    throw new Error(t('err_unknown_fmt', { ext }));
  }

  rootObj.updateMatrixWorld(true);
  const parts = [];
  const embMats = new Map();
  let totalVerts = 0, totalTris = 0;
  let meshCounter = 0;
  const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];

  rootObj.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;
    const geom = child.geometry.clone();
    geom.applyMatrix4(child.matrixWorld);
    const pos = geom.getAttribute('position');
    if (!pos || pos.count === 0) return;

    const baseName = child.name || `mesh_${++meshCounter}`;
    let partName = baseName;
    let suffix = 1;
    while (parts.some((p) => p.name === partName)) partName = `${baseName}_${suffix++}`;

    const verts = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      verts[i * 3] = x; verts[i * 3 + 1] = y; verts[i * 3 + 2] = z;
      if (x < bmin[0]) bmin[0] = x; if (x > bmax[0]) bmax[0] = x;
      if (y < bmin[1]) bmin[1] = y; if (y > bmax[1]) bmax[1] = y;
      if (z < bmin[2]) bmin[2] = z; if (z > bmax[2]) bmax[2] = z;
    }

    const uvAttr = geom.getAttribute('uv');
    const uvs = new Float32Array(pos.count * 2);
    if (uvAttr) {
      for (let i = 0; i < pos.count; i++) {
        uvs[i * 2] = uvAttr.getX(i); uvs[i * 2 + 1] = uvAttr.getY(i);
      }
    }

    const idx = geom.getIndex();
    let faces;
    if (idx) {
      faces = new Uint32Array(idx.count);
      for (let i = 0; i < idx.count; i++) faces[i] = idx.getX(i);
    } else {
      faces = new Uint32Array(pos.count);
      for (let i = 0; i < pos.count; i++) faces[i] = i;
    }

    const low = partName.toLowerCase();
    let category = 'hull';
    if (low.includes('track')) category = 'track';
    else if (low.includes('turret')) category = 'turret';
    else if (low.includes('gun') || low.includes('barrel')) category = 'gun';
    else if (low.includes('wheel')) category = 'wheel';

    // Preserve GLB/3MF embedded material if it has a texture or custom color
    if (child.material && !Array.isArray(child.material) && (child.material.map || ext === 'glb' || ext === 'gltf')) {
      const clonedMat = child.material.clone();
      clonedMat.side = THREE.DoubleSide;
      embMats.set(partName, clonedMat);
    }

    totalVerts += pos.count;
    totalTris += Math.floor(faces.length / 3);
    parts.push({
      name: partName,
      verts, uvs, faces,
      vertCount: pos.count,
      triCount: Math.floor(faces.length / 3),
      node_idx: -1,
      skinned: true,
      category,
      in_turret: category === 'turret' || category === 'gun',
      wtm: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    });
    geom.dispose();
  });

  if (!parts.length) throw new Error(t('err_no_geom'));

  // Auto-normalize millimeter-scaled STLs/OBJs into realistic meter scale (~8m) for clean viewport framing
  const maxSpan = Math.max(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2], 0.001);
  if (maxSpan > 80 && ext !== 'grp') {
    const factor = 0.001; // mm -> m
    for (const p of parts) {
      for (let i = 0; i < p.verts.length; i++) p.verts[i] *= factor;
    }
    for (let k = 0; k < 3; k++) { bmin[k] *= factor; bmax[k] *= factor; }
  }

  return {
    model: {
      name: filename.replace(/\.[^.]+$/, ''),
      file: filename,
      variants: ['default'],
      active_variant: 'default',
      lod_count: 1,
      lod_index: 0,
      bbox_min: bmin,
      bbox_max: bmax,
      total_verts: totalVerts,
      total_tris: totalTris,
      skeleton: [],
      rig_nodes: { turret: [], gun: [], wheel: [] },
      parts,
    },
    embMats,
  };
}

function mountParsedModel(vehicle, parsed, embMats, loadMs) {
  clearScene();
  state.hiddenParts.clear();
  if (embMats) {
    for (const [k, m] of embMats.entries()) state.embeddedMaterials.set(k, m);
  }
  state.currentHeader = parsed;
  state.currentVariant = parsed.active_variant;
  state.rigNodes = parsed.rig_nodes || { turret: [], gun: [], wheel: [] };

  // Build hierarchical skeleton groups
  const skelContainer = new THREE.Group();
  vehicleRoot.add(skelContainer);
  const skel = parsed.skeleton || [];
  for (let i = 0; i < skel.length; i++) {
    const g = new THREE.Group();
    g.name = skel[i].name;
    const m = new THREE.Matrix4().fromArray(skel[i].tm);
    g.matrixAutoUpdate = false;
    g.matrix.copy(m);
    state.skelGroups.push(g);
    state.skelBaseMatrices.push(m);
  }
  for (let i = 0; i < skel.length; i++) {
    const p = skel[i].parent;
    if (p >= 0 && p < state.skelGroups.length && p !== i) state.skelGroups[p].add(state.skelGroups[i]);
    else skelContainer.add(state.skelGroups[i]);
  }
  computeRigSigns();

  buildTexturedMaterials(state.paintId);

  for (const part of parsed.parts) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(part.verts, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(part.uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(part.faces, 1));
    geom.computeVertexNormals();

    const mesh = new THREE.Mesh(geom, state.texturedMaterials[part.category] || state.texturedMaterials.hull);
    mesh.name = part.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Auto-hide FX, emitter, dummy, propeller blur billboards, exhaust/gunfire flame cards,
    // dynamic_null helpers, and damaged duplicate meshes when viewing intact models!
    const matInfo = part.mat_key && parsed.materials ? parsed.materials[part.mat_key] : null;
    const isDmgVariant = (parsed.active_variant || '').toLowerCase().endsWith('_dmg');
    const isAutoHidden =
      AUTO_HIDE_FX_REGEX.test(part.name) ||
      (matInfo && (AUTO_HIDE_MAT_CLS_REGEX.test(matInfo.cls || '') || AUTO_HIDE_TEX_REGEX.test(matInfo.t0 || ''))) ||
      (!isDmgVariant && AUTO_HIDE_DMG_PART_REGEX.test(part.name));
    if (isAutoHidden) {
      mesh.visible = false;
      state.hiddenParts.add(part.name);
    }

    if (!part.skinned && part.node_idx >= 0 && part.node_idx < state.skelGroups.length) {
      state.skelGroups[part.node_idx].add(mesh);
    } else {
      if (!part.skinned && part.wtm) {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(part.wtm);
      }
      vehicleRoot.add(mesh);
    }

    state.partEntries.set(part.name, {
      mesh,
      category: part.category,
      skinned: part.skinned,
      inTurret: part.in_turret,
      turretIdx: turretOfNode(part.node_idx, state.rigNodes.turret || []),
      matKey: part.mat_key || '',
    });
  }

  vehicleRoot.position.set(0, 0, 0);
  vehicleRoot.updateMatrixWorld(true);
  const visBox = new THREE.Box3();
  const groundBox = new THREE.Box3();
  for (const [name, entry] of state.partEntries.entries()) {
    if (state.hiddenParts.has(name)) continue;
    visBox.expandByObject(entry.mesh);
    if (entry.category === 'track' || entry.category === 'wheel') {
      groundBox.expandByObject(entry.mesh);
    }
  }
  const refBox = !visBox.isEmpty() ? visBox : new THREE.Box3().setFromObject(vehicleRoot);
  if (!refBox.isEmpty()) {
    const center = new THREE.Vector3();
    refBox.getCenter(center);
    // Only ground on track/wheel for ground vehicles (tracks present); aircraft/helis with
    // retracted landing gear must ground on their lowest visible point so pylons/belly never sink into the grid!
    const hasTracks = parsed.parts.some((p) => p.category === 'track');
    const minY = (hasTracks && !groundBox.isEmpty()) ? groundBox.min.y : refBox.min.y;
    vehicleRoot.position.set(-center.x, -minY, -center.z);
  }

  els.btnPhysTracks.classList.toggle('hidden', !parsed.has_phys_tracks);
  els.btnPhysTracks.classList.toggle('active', !!parsed.phys_tracks_active);

  loadServerTextures(vehicle, parsed, state.paintId);
  updateViewportHud(vehicle, parsed, loadMs);
  populateLodAndVariant(parsed);
  findTurrets();
  updateRigSummary();
  renderPartsList();
  updatePrintDimensions();
  applyActiveMaterials();
  applyRigPose();
  frameCamera('iso');
  els.btnExport.disabled = false;
}

let loadTicket = 0;

async function selectVehicle(vehicle, lod = 0, variant = '') {
  const ticket = ++loadTicket; // a newer click wins over a slower, older one
  const isStale = () => ticket !== loadTicket;
  const resolvedVariant = variant || vehicle.default_variant || '';
  const isNew = !state.currentVehicle || vehicleKey(state.currentVehicle) !== vehicleKey(vehicle);
  state.currentVehicle = vehicle;
  state.currentLod = lod;
  state.currentVariant = resolvedVariant;
  els.btnExport.disabled = true;
  if (isNew) {
    resetPoseValues();
    state.paintId = 'auto';
    state.usePhysTracks = false;
    syncPaintSwatchUI();
  }
  renderCatalog();

  els.welcomeOverlay.classList.add('hidden');
  els.loadingText.textContent = t('loading_vehicle', { name: vehicle.name });
  els.loadingOverlay.classList.remove('hidden');

  try {
    const t0 = performance.now();
    const ext = (vehicle.format || 'grp').toLowerCase();

    if (vehicle.source === 'server' && ext === 'grp') {
      // Fast binary fetch from local Flask backend
      const params = new URLSearchParams({ lod: String(lod) });
      if (resolvedVariant) params.set('variant', resolvedVariant);
      if (state.usePhysTracks) params.set('phys_tracks', '1');
      const res = await fetch(`./api/vehicle/${encodeURIComponent(vehicle.category)}/${encodeURIComponent(vehicle.file)}/mesh?${params}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      if (isStale()) return;
      const view = new DataView(buf);
      const headerLen = view.getUint32(0, true);
      const header = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf, 4, headerLen)));
      let offset = 4 + headerLen + ((4 - (headerLen % 4)) % 4);
      const parts = [];
      for (const p of header.parts) {
        const verts = new Float32Array(buf, offset, p.verts * 3); offset += p.verts * 12;
        const uvs = new Float32Array(buf, offset, p.verts * 2); offset += p.verts * 8;
        const faces = new Uint32Array(buf, offset, p.tris * 3); offset += p.tris * 12;
        parts.push({ ...p, verts, uvs, faces, vertCount: p.verts, triCount: p.tris });
      }
      header.parts = parts;
      mountParsedModel(vehicle, header, null, Math.round(performance.now() - t0));
    } else {
      // 100% Client-Side Parsing (GitHub Pages / Drag & Drop / WoT / DCS / GLB / OBJ / STL / 3MF!)
      const arrayBuffer = await getBrowserArrayBuffer(vehicle);
      let parsed, embMats = null;
      if (ext === 'grp') {
        parsed = await parseDagorGrpBuffer(arrayBuffer, vehicle.file, resolvedVariant, lod);
      } else if (ext === 'primitives_processed' || ext === 'primitives' || ext === 'pkg') {
        parsed = parseWotPackageOrPrimitive(arrayBuffer, vehicle.file);
      } else if (ext === 'edm') {
        parsed = parseDcsEdmBuffer(arrayBuffer, vehicle.file);
      } else {
        const res = await parseStandard3DObject(arrayBuffer, vehicle.file, ext);
        parsed = res.model;
        embMats = res.embMats;
      }
      if (isStale()) return;
      if (ext === 'grp' && vehicle.default_variant) {
        // Packed archives hold hundreds of unrelated vehicles: offer only variants of this one
        const base = vehicle.default_variant;
        parsed.variants = parsed.variants.filter((v) => v === base || v.startsWith(`${base}_dmg`) || v.startsWith(`${base}_xray`));
      }
      mountParsedModel(vehicle, parsed, embMats, Math.round(performance.now() - t0));
    }
  } catch (err) {
    if (isStale()) return;
    console.error(err);
    // Never leave the previous model on screen (and exportable) under the new name
    clearScene();
    state.hiddenParts.clear();
    state.currentVehicle = null;
    state.currentHeader = null;
    els.vpTitleBar.classList.add('hidden');
    els.vpPaintBar.classList.add('hidden');
    els.welcomeOverlay.classList.remove('hidden');
    renderCatalog();
    renderPartsList();
    updateRigSummary();
    updatePrintDimensions();
    showToast(t('toast_error', { msg: err.message }), true);
  } finally {
    if (!isStale()) els.loadingOverlay.classList.add('hidden');
  }
}

// =============================================================================
// HUD, Camera, Parts, Print Dimensions & Export
// =============================================================================

function updateViewportHud(vehicle, header, loadMs) {
  state.lastLoadMs = loadMs;
  els.vpTitleBar.classList.remove('hidden');
  els.vpVehicleName.textContent = `${vehicle.name} (${vehicle.nation})`;
  const sx = (header.bbox_max[0] - header.bbox_min[0]).toFixed(2);
  const sy = (header.bbox_max[1] - header.bbox_min[1]).toFixed(2);
  const sz = (header.bbox_max[2] - header.bbox_min[2]).toFixed(2);
  const trackCount = header.parts.filter((p) => p.category === 'track').length;
  const locale = getLang() === 'de' ? 'de-DE' : 'en-US';
  const trackBadge = trackCount > 0 ? ` · ${trackCount} ${t('hud_tracks')}` : '';
  els.vpVehicleMeta.textContent =
    `${header.total_tris.toLocaleString(locale)} ${t('hud_tris')} · ${header.parts.length} ${t('hud_parts')}${trackBadge} · ` +
    `${sx} × ${sz} × ${sy} m · ${loadMs} ms`;
}

function populateLodAndVariant(header) {
  els.lodSelect.innerHTML = '';
  for (let i = 0; i < header.lod_count; i++) {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = i === 0 ? t('lod_max') : t('lod_n', { n: i });
    if (i === header.lod_index) opt.selected = true;
    els.lodSelect.appendChild(opt);
  }
  els.variantSelect.innerHTML = '';
  for (const v of header.variants) {
    const opt = document.createElement('option');
    opt.value = v;
    if (v.endsWith('_dmg')) opt.textContent = t('variant_dmg', { v });
    else if (v.endsWith('_xray')) opt.textContent = t('variant_xray', { v });
    else opt.textContent = t('variant_normal', { v });
    if (v === header.active_variant) opt.selected = true;
    els.variantSelect.appendChild(opt);
  }
}

function updateRigSummary() {
  const tCount = state.rigNodes.turret?.length || 0;
  const gCount = state.rigNodes.gun?.length || 0;
  const wCount = state.rigNodes.wheel?.length || 0;
  els.rigSummary.textContent = t('rig_summary', { t: tCount, g: gCount, w: wCount });
  els.vpTurretQuick.classList.toggle('hidden', tCount === 0);
  els.vpTurretDiv.classList.toggle('hidden', tCount === 0);
  renderTurretChoice();
}

function getVisibleWorldBox(precise = false) {
  vehicleRoot.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const [name, entry] of state.partEntries.entries()) {
    if (!state.hiddenParts.has(name)) box.expandByObject(entry.mesh, precise);
  }
  return box;
}

function frameCamera(preset = 'iso') {
  const box = getVisibleWorldBox();
  if (box.isEmpty()) return;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z, 2.5);
  const dist = maxDim * 1.45;
  controls.target.copy(center);
  if (preset === 'front') camera.position.set(center.x + dist, center.y + size.y * 0.22, center.z);
  else if (preset === 'side') camera.position.set(center.x, center.y + size.y * 0.2, center.z + dist);
  else if (preset === 'top') camera.position.set(center.x, center.y + dist * 1.2, center.z + 0.01);
  else if (preset === 'bottom') camera.position.set(center.x + dist * 0.35, center.y - dist * 0.92, center.z + dist * 0.48);
  else camera.position.set(center.x + dist * 0.78, center.y + dist * 0.45, center.z + dist * 0.78);
  controls.update();
}

const AUTO_HIDE_FX_REGEX = /^(emtr_|flare|jet_flame|dummy|metaparts|water_cull|cull_|occluder|prop_side|prop0[23]_|fire\d|afterburner)|(_blur|_cull$|muzzle_flash|prop_blur|rotor_blur|flame_|_flame\d*$)/i;
const AUTO_HIDE_MAT_CLS_REGEX = /^(propeller_|aces_weapon_fire|dynamic_null|dynamic_exhaust|afterburner)/i;
const AUTO_HIDE_TEX_REGEX = /(propmask|prop_circle|prop_side|_rb\d*_[mt]|_blur)/i;
const AUTO_HIDE_DMG_PART_REGEX = /(_dmg\d*$|^dmg_)/i;
const FRAGILE_REGEX = /(antenna|emtr|flare|flame|blur|dummy|metaparts|chute|optic|glass|light|flag|cable|rope|net|bush|deco|leaf|wire|chain|muzzle_flash|mg_belt)/i;

function renderPartsList() {
  const header = state.currentHeader;
  if (!header) {
    els.partsList.innerHTML = `<div class="empty-hint">${t('parts_empty')}</div>`;
    els.partsCount.textContent = '0';
    return;
  }
  const q = els.partSearch.value.trim().toLowerCase();
  els.partsCount.textContent = `${header.parts.length - state.hiddenParts.size}/${header.parts.length}`;
  const locale = getLang() === 'de' ? 'de-DE' : 'en-US';

  const frag = document.createDocumentFragment();
  for (const p of header.parts) {
    if (q && !p.name.toLowerCase().includes(q) && !p.category.includes(q)) continue;
    const row = document.createElement('label');
    row.className = 'part-row';
    const checked = !state.hiddenParts.has(p.name);
    const catLabel = getCatLabel(p.category);
    row.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <span class="part-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
      <span class="part-cat cat-${escapeHtml(p.category)}">${escapeHtml(catLabel)}</span>
      <span class="part-tris">${(p.triCount ?? p.tris ?? 0).toLocaleString(locale)}</span>
    `;
    const cb = row.querySelector('input');
    cb.addEventListener('change', () => {
      if (cb.checked) state.hiddenParts.delete(p.name);
      else state.hiddenParts.add(p.name);
      const entry = state.partEntries.get(p.name);
      if (entry) entry.mesh.visible = cb.checked;
      els.partsCount.textContent = `${header.parts.length - state.hiddenParts.size}/${header.parts.length}`;
      updatePrintDimensions();
    });
    frag.appendChild(row);
  }
  els.partsList.innerHTML = '';
  els.partsList.appendChild(frag);
}

function hideFragileParts() {
  if (!state.currentHeader) return;
  let count = 0;
  for (const p of state.currentHeader.parts) {
    if (FRAGILE_REGEX.test(p.name)) {
      state.hiddenParts.add(p.name);
      const entry = state.partEntries.get(p.name);
      if (entry) entry.mesh.visible = false;
      count++;
    }
  }
  renderPartsList();
  updatePrintDimensions();
  showToast(count > 0 ? t('toast_fragile_hidden', { count }) : t('toast_no_fragile'));
}

function toggleTracksVisibility() {
  if (!state.currentHeader) return;
  const trackParts = state.currentHeader.parts.filter((p) => p.category === 'track');
  if (!trackParts.length) {
    showToast(t('toast_no_tracks'));
    return;
  }
  const anyVisible = trackParts.some((p) => !state.hiddenParts.has(p.name));
  for (const p of trackParts) {
    if (anyVisible) state.hiddenParts.add(p.name);
    else state.hiddenParts.delete(p.name);
    const entry = state.partEntries.get(p.name);
    if (entry) entry.mesh.visible = !anyVisible;
  }
  renderPartsList();
  updatePrintDimensions();
  showToast(anyVisible ? t('toast_tracks_hidden') : t('toast_tracks_shown'));
}

function toggleWeaponsVisibility() {
  if (!state.currentHeader) return;
  const weaponParts = state.currentHeader.parts.filter((p) => p.category === 'weapon');
  if (!weaponParts.length) {
    showToast(t('toast_no_weapons'));
    return;
  }
  const anyVisible = weaponParts.some((p) => !state.hiddenParts.has(p.name));
  for (const p of weaponParts) {
    if (anyVisible) state.hiddenParts.add(p.name);
    else state.hiddenParts.delete(p.name);
    const entry = state.partEntries.get(p.name);
    if (entry) entry.mesh.visible = !anyVisible;
  }
  renderPartsList();
  updatePrintDimensions();
  showToast(anyVisible ? t('toast_weapons_hidden') : t('toast_weapons_shown'));
}

function updatePrintDimensions() {
  const box = getVisibleWorldBox(true); // same bounds as the exporter, also for a turned turret
  if (box.isEmpty()) {
    els.dimL.textContent = '— mm'; els.dimW.textContent = '— mm'; els.dimH.textContent = '— mm';
    els.printWarning.classList.add('hidden');
    return;
  }
  const size = new THREE.Vector3();
  box.getSize(size);
  const mmPerMeter = state.scaleMode === 'length'
    ? state.targetLengthMm / Math.max(size.x, size.z, 0.001)
    : 1000.0 / state.scaleRatio;

  const lMm = size.x * mmPerMeter, wMm = size.z * mmPerMeter, hMm = size.y * mmPerMeter;
  els.dimL.textContent = `${lMm.toFixed(1)} mm`;
  els.dimW.textContent = `${wMm.toFixed(1)} mm`;
  els.dimH.textContent = `${hMm.toFixed(1)} mm`;
  els.printWarning.classList.toggle('hidden', !(lMm > 250 || wMm > 250 || hMm > 250));
  const plateMeters = 250.0 / mmPerMeter;
  buildPlateGroup.scale.set(plateMeters, 1, plateMeters);
}

async function exportCurrentModel() {
  if (!state.currentVehicle || !state.currentHeader) return;
  els.btnExport.disabled = true;
  els.btnExportLabel.textContent = t('export_working');
  await new Promise((r) => setTimeout(r, 30)); // let the label paint before the heavy work

  const usePose = els.chkApplyPose.checked && state.rigEnabled;
  const savedPose = [state.rigEnabled, state.turretYaw, state.gunPitch];
  let poseChanged = false;
  const fmt = state.exportFormat;
  try {
    let blob, filename;

    if (state.exportFormat === 'glb') {
      // Textured glTF 2.0 (.GLB) export directly from Three.js scene (with all real game textures & pose!)
      if (!usePose) { poseChanged = true; state.rigEnabled = false; applyRigPose(); }
      const exporter = new GLTFExporter();
      const glbBuffer = await new Promise((resolve, reject) => {
        exporter.parse(
          vehicleRoot,
          (res) => resolve(res),
          (err) => reject(err),
          { binary: true, onlyVisible: true }
        );
      });
      blob = new Blob([glbBuffer], { type: 'model/gltf-binary' });
      filename = `${state.currentHeader.name}.glb`;
    } else if (state.hasBackend && state.currentVehicle.source === 'server' && state.currentVehicle.format === 'grp') {
      const payload = {
        format: state.exportFormat,
        variant: state.currentVariant,
        lod: state.currentLod,
        phys_tracks: state.usePhysTracks,
        scale_mode: state.scaleMode,
        scale_ratio: state.scaleRatio,
        target_length_mm: state.targetLengthMm,
        z_up: els.chkZUp.checked,
        ground_on_plate: els.chkGround.checked,
        hidden_parts: Array.from(state.hiddenParts),
        apply_pose: usePose,
        turret_yaw: usePose && state.turretEnabled ? Object.fromEntries(state.turretYaw) : 0,
        gun_pitch: usePose && state.gunEnabled ? Object.fromEntries(state.gunPitch) : 0,
        wheel_spin: usePose && state.wheelsEnabled ? state.wheelSpinDeg : 0,
        solidify_mm: els.chkSolidify.checked ? (parseFloat(els.solidifyMmInput.value) || 0.8) : 0.0,
        flat_tracks: els.chkFlatTracks.checked,
        tilt_barrel_45: els.chkTiltBarrel.checked,
      };
      const res = await fetch(`./api/vehicle/${encodeURIComponent(state.currentVehicle.category)}/${encodeURIComponent(state.currentVehicle.file)}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const m = cd.match(/filename="([^"]+)"/);
      filename = m ? m[1] : `${state.currentHeader.name}.stl`;
    } else {
      // 100% Client-Side Export (works on GitHub Pages & for all Community/WoT/DCS models!)
      poseChanged = true;
      if (!usePose) state.rigEnabled = false;
      // Separate parts are laid out for printing, so a turned turret or raised gun would tilt them
      if (fmt === 'kit_zip' || fmt === 'split_zip') state.turretYaw = new Map();
      if (fmt === 'kit_zip') state.gunPitch = new Map();
      applyRigPose();
      vehicleRoot.updateMatrixWorld(true);
      const res = exportSceneClientSide({
        modelName: state.currentHeader.name,
        partEntries: state.partEntries,
        hiddenParts: state.hiddenParts,
        format: state.exportFormat,
        scaleMode: state.scaleMode,
        scaleRatio: state.scaleRatio,
        targetLengthMm: state.targetLengthMm,
        zUp: els.chkZUp.checked,
        groundOnPlate: els.chkGround.checked,
        flatTracks: els.chkFlatTracks.checked,
        tiltBarrel45: els.chkTiltBarrel.checked,
        solidifyMm: els.chkSolidify.checked ? (parseFloat(els.solidifyMmInput.value) || 0.8) : 0.0,
      });
      blob = res.blob;
      filename = res.filename;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000); // the browser may still be reading it
    showToast(t('toast_exported', { name: filename, size: (blob.size / (1024 * 1024)).toFixed(2) }));
  } catch (err) {
    showToast(t('toast_export_failed', { msg: err.message }), true);
  } finally {
    if (poseChanged) {
      [state.rigEnabled, state.turretYaw, state.gunPitch] = savedPose;
      applyRigPose();
    }
    els.btnExport.disabled = !state.currentHeader;
    updateExportButtonLabel();
  }
}

function syncPaintSwatchUI() {
  els.paintSwatches.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.paint === state.paintId));
}

// =============================================================================
// Event Wiring + Drag & Drop
// =============================================================================

// Language switcher (EN default / DE)
els.langToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('.lang-btn');
  if (!btn) return;
  setLang(btn.dataset.lang);
  refreshDynamicI18n();
});

els.btnApplyPath.addEventListener('click', () => applyServerPath(els.gamePathInput.value));
els.gamePathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyServerPath(els.gamePathInput.value); });
els.btnBrowseFolder.addEventListener('click', browseServerFolder);

els.btnPickBrowserFolder.addEventListener('click', pickBrowserDirectory);
els.btnPickBrowserFiles.addEventListener('click', () => els.fileImportInput.click());
els.btnImportFile.addEventListener('click', () => els.fileImportInput.click());
els.btnWelcomeImport.addEventListener('click', () => els.fileImportInput.click());

els.fileImportInput.addEventListener('change', (e) => { const src = sourcesFromFileList(e.target.files); e.target.value = ''; importSources(async () => src); });
els.dirImportInput.addEventListener('change', (e) => { const src = sourcesFromFileList(e.target.files); e.target.value = ''; importSources(async () => src); });

// Community Modal
const openCommunityModal = () => els.communityModal.classList.remove('hidden');
const closeCommunityModal = () => els.communityModal.classList.add('hidden');
els.btnCommunityModal.addEventListener('click', openCommunityModal);
els.btnWelcomeCommunity.addEventListener('click', openCommunityModal);
els.btnCloseCommunity.addEventListener('click', closeCommunityModal);
els.communityModal.addEventListener('click', (e) => { if (e.target === els.communityModal) closeCommunityModal(); });
els.btnModalImportFile.addEventListener('click', () => { closeCommunityModal(); els.fileImportInput.click(); });
els.btnModalImportDir.addEventListener('click', () => { closeCommunityModal(); pickBrowserDirectory(); });

// Drag & Drop anywhere on window
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  if (!e.dataTransfer?.types?.includes('Files')) return;
  dragDepth++;
  els.dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add('hidden');
  if (e.dataTransfer?.files?.length) {
    const pending = sourcesFromDrop(e.dataTransfer); // must start inside the event
    importSources(() => pending);
  }
});

// Category & Nation filters
els.categoryTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.cat-tab');
  if (btn) setActiveCategory(btn.dataset.cat);
});
els.vehicleSearch.addEventListener('input', () => { state.searchQuery = els.vehicleSearch.value; renderCatalog(); });
els.nationFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  setActiveNation(btn.dataset.nation);
  renderCatalog();
});

// Right sidebar tabs
els.rightTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab-btn');
  if (!btn) return;
  const tab = btn.dataset.tab;
  els.rightTabs.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
});

// Shading, Sharp Edges, Paint Swatches
document.querySelectorAll('[data-shader]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.shaderMode = btn.dataset.shader;
    document.querySelectorAll('[data-shader]').forEach((b) => b.classList.toggle('active', b === btn));
    applyActiveMaterials();
  });
});
els.btnSharpEdges.addEventListener('click', () => {
  state.sharpEdges = !state.sharpEdges;
  els.btnSharpEdges.classList.toggle('active', state.sharpEdges);
  applyActiveMaterials();
});
els.btnPhysTracks.addEventListener('click', () => {
  state.usePhysTracks = !state.usePhysTracks;
  els.btnPhysTracks.classList.toggle('active', state.usePhysTracks);
  if (state.currentVehicle) {
    selectVehicle(state.currentVehicle, state.currentLod, state.currentVariant);
  }
});
els.paintSwatches.addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (!sw) return;
  state.paintId = sw.dataset.paint;
  syncPaintSwatchUI();
  if (state.currentVehicle && state.currentHeader) {
    loadServerTextures(state.currentVehicle, state.currentHeader, state.paintId);
  }
});

// Camera, LOD, Variant, Build plate
document.querySelectorAll('[data-cam]').forEach((btn) => btn.addEventListener('click', () => frameCamera(btn.dataset.cam)));
els.lodSelect.addEventListener('change', () => {
  if (state.currentVehicle) selectVehicle(state.currentVehicle, parseInt(els.lodSelect.value, 10), state.currentVariant);
});
els.variantSelect.addEventListener('change', () => {
  if (state.currentVehicle) selectVehicle(state.currentVehicle, state.currentLod, els.variantSelect.value);
});
els.btnBuildPlate.addEventListener('click', () => {
  state.showBuildPlate = !state.showBuildPlate;
  buildPlateGroup.visible = state.showBuildPlate;
  els.btnBuildPlate.classList.toggle('active', state.showBuildPlate);
  updatePrintDimensions();
});

// Export controls
els.formatToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  state.exportFormat = btn.dataset.fmt;
  els.formatToggle.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  els.splitHint.classList.toggle('hidden', state.exportFormat !== 'split_zip');
  els.kitHint.classList.toggle('hidden', state.exportFormat !== 'kit_zip');
  els.glbHint.classList.toggle('hidden', state.exportFormat !== 'glb');
  els.kitOptionsBox.classList.toggle('hidden', state.exportFormat !== 'kit_zip');
  updateExportButtonLabel();
});
els.scaleModeToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  state.scaleMode = btn.dataset.mode;
  els.scaleModeToggle.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  els.ratioRow.classList.toggle('hidden', state.scaleMode !== 'ratio');
  els.lengthRow.classList.toggle('hidden', state.scaleMode !== 'length');
  updatePrintDimensions();
});
els.scalePresets.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  state.scaleRatio = parseFloat(btn.dataset.ratio);
  els.scalePresets.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
  updatePrintDimensions();
});
els.targetLengthRange.addEventListener('input', () => {
  state.targetLengthMm = parseFloat(els.targetLengthRange.value);
  els.targetLengthInput.value = state.targetLengthMm;
  updatePrintDimensions();
});
els.targetLengthInput.addEventListener('input', () => {
  const val = parseFloat(els.targetLengthInput.value);
  if (val > 0) {
    state.targetLengthMm = val;
    els.targetLengthRange.value = Math.min(350, Math.max(40, val));
    updatePrintDimensions();
  }
});
els.btnHideFragileQuick.addEventListener('click', hideFragileParts);
els.btnToggleTracksQuick.addEventListener('click', toggleTracksVisibility);
els.btnToggleWeaponsQuick.addEventListener('click', toggleWeaponsVisibility);
els.btnExport.addEventListener('click', exportCurrentModel);

// Articulation controls
els.chkRigEnabled.addEventListener('change', () => {
  state.rigEnabled = els.chkRigEnabled.checked;
  els.rigControlsBody.classList.toggle('rig-disabled', !state.rigEnabled);
  applyRigPose(); updatePrintDimensions();
});
function setTurretYaw(deg) {
  state.autoTurret = false;
  els.chkAutoTurret.checked = false;
  for (const i of chosenTurrets()) state.turretYaw.set(i, deg);
  showChosenPose();
  applyRigPose();
  updatePrintDimensions();
}

els.chkTurretEnabled.addEventListener('change', () => {
  state.turretEnabled = els.chkTurretEnabled.checked;
  els.sliderTurretYaw.disabled = !state.turretEnabled;
  els.quickTurretYaw.disabled = !state.turretEnabled;
  applyRigPose(); updatePrintDimensions();
});
els.sliderTurretYaw.addEventListener('input', () => setTurretYaw(parseFloat(els.sliderTurretYaw.value)));
els.quickTurretYaw.addEventListener('input', () => setTurretYaw(parseFloat(els.quickTurretYaw.value)));
for (const sel of [els.turretSelect, els.quickTurretSelect]) {
  sel.addEventListener('change', () => {
    state.turretChoice = sel.value === 'all' ? 'all' : Number(sel.value);
    renderTurretChoice();
  });
}
els.chkAutoTurret.addEventListener('change', () => { state.autoTurret = els.chkAutoTurret.checked; });
els.chkGunEnabled.addEventListener('change', () => {
  state.gunEnabled = els.chkGunEnabled.checked;
  showChosenPose();
  applyRigPose(); updatePrintDimensions();
});
els.sliderGunPitch.addEventListener('input', () => {
  const deg = parseFloat(els.sliderGunPitch.value);
  for (const i of chosenGuns()) state.gunPitch.set(i, deg);
  showChosenPose();
  applyRigPose(); updatePrintDimensions();
});
els.chkWheelsEnabled.addEventListener('change', () => {
  state.wheelsEnabled = els.chkWheelsEnabled.checked;
  els.sliderWheelSpin.disabled = !state.wheelsEnabled;
  applyRigPose();
});
els.sliderWheelSpin.addEventListener('input', () => {
  state.autoWheels = false; els.chkAutoWheels.checked = false;
  state.wheelSpinDeg = parseFloat(els.sliderWheelSpin.value);
  els.valWheelSpin.textContent = `${state.wheelSpinDeg}°`;
  applyRigPose();
});
els.chkAutoWheels.addEventListener('change', () => { state.autoWheels = els.chkAutoWheels.checked; });
els.btnResetPose.addEventListener('click', () => { resetPoseValues(); applyRigPose(); updatePrintDimensions(); });

// Parts controls
els.partSearch.addEventListener('input', renderPartsList);
els.btnPartsAll.addEventListener('click', () => {
  state.hiddenParts.clear();
  for (const entry of state.partEntries.values()) entry.mesh.visible = true;
  renderPartsList(); updatePrintDimensions();
});
els.btnPartsNone.addEventListener('click', () => {
  if (!state.currentHeader) return;
  for (const p of state.currentHeader.parts) {
    state.hiddenParts.add(p.name);
    const entry = state.partEntries.get(p.name);
    if (entry) entry.mesh.visible = false;
  }
  renderPartsList(); updatePrintDimensions();
});
els.btnToggleTracks.addEventListener('click', toggleTracksVisibility);
els.btnToggleWeapons.addEventListener('click', toggleWeaponsVisibility);
els.btnHideFragile.addEventListener('click', hideFragileParts);

// Boot
bootApp();
