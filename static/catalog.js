/**
 * Turns picked, dropped or scanned files into catalog entries (browser mode).
 * Mirrors the folder rules of the local server in app.py.
 */

import { listDagorModels } from './parsers/dagor_grp.js';

const SUPPORTED_EXTS = ['.grp', '.glb', '.gltf', '.obj', '.stl', '.3mf', '.primitives_processed', '.primitives', '.pkg', '.edm'];
const UTILITY_GRPS = new Set(['tanks.grp', 'aircrafts.grp', 'aircraft_logic.grp', 'aircraft_xray.grp', 'ships.grp']);
// Archives that hold many complete vehicles instead of one
const PACKED_GRPS = { 'air.grp': 'aircrafts', 'heliaircrafts.grp': 'helicopters' };
const SKIP_DIRS = new Set(['cache', 'sound', 'video', 'ui', 'compiledshaders', 'locales', 'win32', 'win64', 'battleye', 'replays', 'screenshots', 'content.hq']);
const MAX_DEPTH = 7;

const PACKED_POD_RE = /(launcher|pylon|_pod\b|adapter|rack|clip|holder|hurl|sul_|lpr_57|ro_57|xm_158|xm_26|martlet|starstreak|brimstone|spear_|sraam|alarm_|terma_|mer$|lau_|bru)/i;

const PACKED_NATIONS = [
  ['DE', ['_german', '_de_', 'tiger_uht', 'bo_105', 'h145m', 'ef_2000', 'alpha_jet_a', 'me_', 'bf_', 'fw_', 'he_', 'ju_', 'do_', 'ta_']],
  ['IL', ['_iaf', 'saraph', 'baz', 'raam', 'barak', 'sufa', 'netz', 'kfir']],
  ['JP', ['_japan', 'f_15j', 'f_2', 'f_16aj', 'ah_1s', 'oh_1', 'ki_', 'a6m']],
  ['CN', ['_china', 'z_10', 'z_11', 'z_19', 'z_9', 'j_10', 'j_11', 'jf_17', 'j_7', 'j_8', 'q_5', 'quing']],
  ['FR', ['_france', 'tiger_ha', 'sa_31', 'sa_34', 'rafale', 'mirage', 'loire', 'mystere', 'etendard']],
  ['IT', ['_italy', '_hungary', '_hungaria', 'a_109', 'a_129', 'aw_249', 't_129', 'f_2000a', 'ab_205', 'g_91', 're_']],
  ['SE', ['saab_', 'jas39', 'hkp', 'ahs', 'se_', 'draken', 'viggen', 'tunnan']],
  ['UK', ['_uk', 'lynx', 'wessex', 'ah_mk1', 'scout_ah', 'wasp_has', 'aw_159', 'rooivalk', 'super_hind', 'typhoon', 'harrier', 'tornado', 'jaguar', 'hunter', 'hawk_', 'spitfire']],
  ['USSR', ['ka_', 'mi_', 'su_', 'mig_', 'yak_', 'il_', 'tu_', 'la_']],
  ['US', ['ah_1', 'ah_6', 'ah_56', 'ah_60', 'ah_64', 'uh_1', 'mh_60', 'oh_58', 'rah_66', 'h_34', 'md_500', 'f_14', 'f_15', 'f_16', 'fa_18', 'f_117', 'f_20', 'f_4', 'f_5', 'a_10', 'av_8', 'b_52']],
];

function inferPackedNation(name) {
  const low = name.toLowerCase();
  return PACKED_NATIONS.find(([, keys]) => keys.some((k) => low.includes(k)))?.[0] || 'OTHER';
}

/** Category of a file, or null when it should not be listed. `relDir` includes the picked folder. */
function categorize(low, relDir) {
  if (!SUPPORTED_EXTS.some((ext) => low.endsWith(ext))) return null;
  if (!low.endsWith('.grp') || !relDir) return 'community'; // single files are always taken as asked
  if (PACKED_GRPS[low]) return PACKED_GRPS[low];
  if (UTILITY_GRPS.has(low) || /_(xray|logic)\.grp$/.test(low)) return null;
  const segs = relDir.toLowerCase().split('/');
  if (segs.includes('tanks')) return 'tanks';
  if (segs.includes('aircrafts')) return 'aircrafts';
  if (segs.includes('ships')) return 'ships';
  // Community models are installed to content/pkg_local or content/pkg_user
  if (segs.some((s) => /^pkg_(local|user)/.test(s))) return 'community';
  // Other game archives (effects, buildings, weapons) are no vehicles
  if (segs.includes('content') || segs.includes('res')) return null;
  return 'community';
}

/**
 * @param {{name: string, relDir: string, getFile: () => Promise<File>}[]} sources
 * @param {(fileName: string) => {name: string, nation: string, default_paint: string}} describe
 */
export async function buildCatalogItems(sources, describe) {
  const items = [];
  for (const { name, relDir, getFile } of sources) {
    const low = name.toLowerCase();
    const category = categorize(low, relDir);
    if (!category) continue;
    const base = {
      file: name,
      relDir,
      category,
      format: low.endsWith('.primitives_processed') ? 'primitives_processed' : low.split('.').pop(),
      source: 'browser',
      getFile,
    };
    if (PACKED_GRPS[low]) {
      try {
        const models = await listDagorModels(await getFile());
        const vehicles = models.filter((m) => m.hasSkeleton && m.size >= 400000 && !/_(dmg|xray)$/.test(m.name) && !PACKED_POD_RE.test(m.name));
        for (const m of vehicles) {
          const meta = describe(m.name);
          const nation = meta.nation === 'MOD' ? inferPackedNation(m.name) : meta.nation;
          items.push({ ...base, ...meta, nation, category: PACKED_GRPS[low], default_variant: m.name });
        }
        if (vehicles.length) continue;
      } catch (err) {
        console.warn(`${name}:`, err);
      }
    }
    items.push({ ...base, ...describe(name) });
  }
  return items;
}

/** Walk a folder opened with showDirectoryPicker(). */
export async function scanDirectoryHandle(root) {
  const out = [];
  async function walk(handle, relDir, depth) {
    if (depth > MAX_DEPTH) return;
    for await (const [name, entry] of handle.entries()) {
      if (entry.kind === 'directory') {
        if (!SKIP_DIRS.has(name.toLowerCase())) await walk(entry, `${relDir}/${name}`, depth + 1);
      } else {
        out.push({ name, relDir, getFile: () => entry.getFile() });
      }
    }
  }
  await walk(root, root.name || 'folder', 0);
  return out;
}

export function sourcesFromFileList(files) {
  return Array.from(files || []).map((f) => ({
    name: f.name,
    relDir: (f.webkitRelativePath || '').split('/').slice(0, -1).join('/'),
    getFile: async () => f,
  }));
}

/** Files and whole folders from a drop. Must be called synchronously inside the drop event. */
export async function sourcesFromDrop(dataTransfer) {
  const entries = Array.from(dataTransfer.items || [])
    .map((i) => (i.kind === 'file' ? i.webkitGetAsEntry?.() : null))
    .filter(Boolean);
  if (!entries.some((e) => e.isDirectory)) return sourcesFromFileList(dataTransfer.files);

  const out = [];
  async function walk(entry, relDir, depth) {
    if (entry.isFile) {
      out.push({ name: entry.name, relDir, getFile: () => new Promise((res, rej) => entry.file(res, rej)) });
      return;
    }
    if (depth > MAX_DEPTH || SKIP_DIRS.has(entry.name.toLowerCase())) return;
    const reader = entry.createReader();
    const dir = relDir ? `${relDir}/${entry.name}` : entry.name;
    for (;;) {
      // readEntries() returns at most 100 entries per call
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, dir, depth + 1);
    }
  }
  for (const e of entries) await walk(e, '', 0);
  return out;
}
