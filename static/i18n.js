/**
 * Armor Foundry Internationalization (i18n)
 * Default language: English ('en')
 * Supported languages: English ('en'), German ('de')
 */

const STORAGE_KEY = 'armor_foundry_lang';

export const TRANSLATIONS = {
  en: {
    brand_sub: '3D Vehicle Studio & Slicer Exporter',
    path_placeholder: 'Asset / game data folder (.grp archives)',
    btn_link: 'Link',
    btn_browse: 'Browse…',
    browser_mode_label: 'Direct Browser Mode (100% local · no download needed)',
    btn_pick_folder: 'Open Game Folder…',
    btn_pick_files: 'Load File…',
    btn_community: '+ Community Models',
    btn_community_title: 'Load custom & community 3D models or formats from other games',
    models_count: '{count} Models',
    tex_hq: 'HQ Textures',
    tex_base: 'Base Textures',
    tex_wasm: 'WebAssembly · Client-Side',

    catalog_title: 'Model Catalog',
    btn_import: '+ Import',
    btn_import_title: 'Load local file (.grp, .glb, .obj, .stl, .3mf, WoT, DCS)',
    cat_tanks: 'Tanks',
    cat_aircrafts: 'Aircraft',
    cat_helicopters: 'Helis',
    cat_ships: 'Ships',
    cat_community: 'Custom',
    search_placeholder: 'Search… (e.g. E100, Tiger, F-16, Bismarck)',
    nation_all: 'All',
    loading_archives: 'Loading model archives…',
    loading_catalog: 'Loading catalog…',
    empty_link_folder: 'Please link an asset folder above or drag & drop a 3D file.',
    empty_browser_mode: 'Click <strong>“Open Game Folder…”</strong> above or drag &amp; drop a <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT <code>.pkg</code>, or DCS <code>.edm</code> file directly into the window!',
    empty_community: 'No custom models yet. Drag &amp; drop a <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT <code>.pkg</code>, or DCS <code>.edm</code> file here!',
    empty_category: 'No models found in this category.',

    drop_title: 'Drop 3D File Here',
    drop_desc: 'Supported: <code>.grp</code> (Dagor/Mods), <code>.glb</code>, <code>.gltf</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, <code>.primitives_processed</code>/<code>.pkg</code> (WoT), <code>.edm</code> (DCS)',
    loading_model: 'Loading 3D model…',
    loading_vehicle: 'Loading {name}…',
    scanning_folder: 'Scanning folder for 3D models…',
    welcome_title: 'Select a Vehicle or Drop a File',
    welcome_desc: 'Pick a tank, aircraft, or ship on the left — or drag &amp; drop any <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT <code>.pkg</code>, or DCS <code>.edm</code> file directly into this window!',
    btn_welcome_import: 'Open 3D File…',
    btn_welcome_community: 'Community Models & Formats',

    paint_label: 'Paint',
    paint_bar_title: 'Select vehicle paint / camo',
    paint_auto: 'Original game paint (from game assets)',
    paint_dunkelgelb: 'Dunkelgelb (Dark Yellow)',
    paint_panzergrau: 'Panzergrau (Panzer Grey)',
    paint_olive_drab: 'Olive Drab',
    paint_soviet_4bo: '4BO Green',
    paint_nato_green: 'NATO Green',
    paint_desert_tan: 'Desert Sand',
    paint_winter_white: 'Winter White',
    paint_primer_red: 'Red Primer',

    shader_textured: 'Painted',
    shader_clay: 'Print Clay',
    shader_metal: 'Metal',
    shader_wireframe: 'Wireframe',
    shader_normals: 'Normals',
    btn_sharp_edges: 'Sharp Edges',
    btn_sharp_edges_title: 'Sharp armor plate edges (Flat Shading)',
    btn_phys_tracks: '3D Tracks',
    btn_phys_tracks_title: 'Load real 3D track links from phys_tracks.grp (also for 3D printing!)',
    lbl_lod: 'LOD',
    lod_max: 'LOD 0 (Max / Print)',
    lod_n: 'LOD {n}',
    lbl_variant: 'Variant',
    variant_normal: 'Normal ({v})',
    variant_dmg: 'Damaged ({v})',
    variant_xray: 'X-Ray ({v})',
    cam_iso: 'Iso',
    cam_front: 'Front',
    cam_side: 'Side',
    cam_top: 'Top',
    cam_bottom: 'Bottom',
    lbl_turret_quick: 'Turret',
    turret_quick_title: 'Rotate turret (Gun & wheels in “Rigging” tab)',
    btn_build_plate: 'Build Plate',
    btn_build_plate_title: 'Toggle 250×250mm 3D print bed preview',

    tab_print: '3D Print',
    tab_rig: 'Rigging',
    tab_parts: 'Parts',

    print_header: '3D Print Export',
    badge_slicer_ready: 'Slicer-Ready',
    lbl_export_mode: 'Export Mode',
    fmt_stl: 'STL',
    fmt_stl_title: 'Complete model in 1 STL file',
    fmt_split: '2 Parts',
    fmt_split_title: '2 STLs in ZIP: Hull & Turret separated',
    fmt_kit: 'Model Kit',
    fmt_kit_title: '6-Part Model Kit (.ZIP): Hull, Turret, Gun, Left/Right Running Gear & Accessories separated',
    fmt_glb: 'GLB',
    fmt_glb_title: 'glTF 2.0 (.GLB) WITH real textures — ideal for Blender, Windows 3D Viewer & multicolor',
    fmt_obj: 'OBJ',
    fmt_obj_title: 'Wavefront OBJ with separate part groups',
    hint_split: 'Creates a <strong>.ZIP</strong> with 2 separate STLs (<code>hull.stl</code> &amp; <code>turret.stl</code>), both flat at Z=0 — ideal for a physically rotatable turret!',
    hint_kit: '<strong>6-Part Model Kit (.ZIP):</strong> Automatically splits the vehicle into <code>01_wanne</code> (Hull), <code>02_turm</code> (Turret), <code>03_kanone</code> (Gun), <code>04/05_laufwerk_l/r</code> (Tracks) &amp; <code>06_zubehoer</code> (Accessories) + printing guide — far fewer supports &amp; cleaner surfaces!',
    hint_glb: '<strong>Textured <code>.GLB</code> (glTF 2.0):</strong> Includes real game textures, alpha-tested tracks &amp; current pose — open directly in <strong>Blender</strong>, <strong>Windows 3D Viewer</strong>, or <strong>Bambu Studio</strong>!',
    lbl_scaling: 'Scaling',
    mode_ratio: 'Scale Ratio',
    mode_length: 'Length (mm)',
    dim_length: 'Length',
    dim_width: 'Width',
    dim_height: 'Height',
    print_warning: 'Model exceeds 250 mm — consider reducing the scale or splitting in your slicer.',
    chk_z_up: 'Z-axis up (Cura / Prusa / Bambu)',
    chk_ground: 'Set flat on build plate (Z = 0)',
    chk_apply_pose: 'Apply current turret / gun pose',
    chk_solidify: 'Thicken thin walls (Solidify)',
    chk_solidify_title: 'Thickens thin single-sided game armor sheets (skirts, hatches) inward for clean slicing',
    chk_flat_tracks: 'Lay L/R running gear flat on side (fewer supports)',
    chk_tilt_barrel: 'Tilt gun barrel 45° (stronger print)',
    btn_hide_fragile_quick: 'Hide Antennas / Thin',
    btn_toggle_tracks_quick: 'Toggle Tracks',
    btn_toggle_weapons_quick: 'Toggle Weapons',

    export_btn_stl: 'Save as 3D Print File (.STL)',
    export_btn_split: 'Save Hull & Turret Split (.ZIP)',
    export_btn_kit: 'Save 6-Part Model Kit (.ZIP)',
    export_btn_glb: 'Save Textured 3D Model (.GLB)',
    export_btn_obj: 'Save as 3D Model (.OBJ)',
    export_working: 'Generating 3D print file…',

    rig_header: 'Articulated Parts',
    rig_none: 'No Model',
    rig_summary: '{t} Turret · {g} Gun · {w} Wheels',
    rig_enable_title: 'Enable Articulation',
    rig_enable_sub: 'Rotate turret, gun & wheels via the skeleton',
    rig_turret_yaw: 'Rotate Turret (Yaw)',
    rig_auto_turret: 'Auto-sweep turret',
    rig_gun_pitch: 'Elevate Gun (Pitch)',
    rig_wheel_spin: 'Spin Wheels',
    rig_auto_wheels: 'Drive animation (continuous wheel spin)',
    btn_reset_pose: 'Reset Pose to 0°',

    parts_header: 'Parts',
    btn_parts_all: 'Show All',
    btn_parts_none: 'Hide All',
    btn_parts_tracks: 'Tracks',
    btn_parts_weapons: 'Weapons',
    btn_parts_fragile: 'Hide Thin',
    part_search_placeholder: 'Filter parts… (track, turret, gun, wheel)',
    parts_empty: 'No model loaded yet.',

    cat_hull: 'Hull',
    cat_turret: 'Turret',
    cat_gun: 'Gun',
    cat_track: 'Track',
    cat_wheel: 'Wheel',
    cat_optic: 'Optic',
    cat_decor: 'Detail',
    cat_weapon: 'Weapon',

    hud_tris: 'triangles',
    hud_parts: 'parts',
    hud_tracks: 'tracks',

    modal_title: 'Community Models & Supported Formats',
    modal_desc: 'Simply <strong>drag &amp; drop</strong> any 3D model into the window — everything runs 100% locally in your browser and can be scaled and exported to <code>.STL</code> right away:',
    fmt_dagor_desc: 'Tanks, aircraft, ships, Enlisted & community mods',
    fmt_std_desc: 'Any models from Printables, MakerWorld, Thingiverse & Sketchfab',
    fmt_wot_desc: 'Directly from WoT packages & BigWorld files',
    fmt_dcs_desc: 'Unencrypted ground vehicles & community mods',
    modal_links_title: 'Free Community 3D Model Sources:',
    btn_modal_file: 'Open Local File(s) Now…',
    btn_modal_dir: 'Open Folder in Browser…',

    toast_invalid_folder: 'Invalid folder',
    toast_linked: 'Linked: {count} models found!',
    toast_linked_loaded: 'Linked: {count} models loaded!',
    toast_folder_blocked: 'No folder opened. If the browser blocks your game folder (e.g. Steam in “Program Files”), drag the folder from Explorer into this window instead.',
    toast_no_supported_folder: 'No supported 3D files (.grp, .glb, .obj, .stl, .3mf, .pkg, .edm) found in this folder.',
    toast_browser_linked: '{count} models linked directly in browser!',
    toast_no_supported_files: 'No supported 3D file found (.grp, .glb, .gltf, .obj, .stl, .3mf, .primitives_processed, .pkg, .edm).',
    toast_files_loaded: '{count} file(s) loaded!',
    toast_error: 'Error: {msg}',
    toast_fragile_hidden: '{count} thin/fragile parts hidden.',
    toast_no_fragile: 'No typical antennas or thin parts found.',
    toast_no_tracks: 'This model has no separate tracks.',
    toast_tracks_hidden: 'Tracks hidden.',
    toast_tracks_shown: 'Tracks shown.',
    toast_no_weapons: 'This model has no external weapons or pylons.',
    toast_weapons_hidden: 'Weapons / pylons hidden.',
    toast_weapons_shown: 'Weapons / pylons shown.',
    toast_exported: 'Exported: {name} ({size} MB)',
    toast_export_failed: 'Export failed: {msg}',
    err_file_access: 'Unable to read file.',
    err_unknown_fmt: 'Unsupported format: .{ext}',
    err_no_geom: 'No 3D geometry found in this file.',
  },

  de: {
    brand_sub: '3D-Fahrzeug-Studio & Slicer-Exporter',
    path_placeholder: 'Asset- / Spieldaten-Ordner (.grp Archive)',
    btn_link: 'Verknüpfen',
    btn_browse: 'Durchsuchen…',
    browser_mode_label: 'Browser-Direktmodus (100% lokal · kein Download nötig)',
    btn_pick_folder: 'Spiele-Ordner öffnen…',
    btn_pick_files: 'Datei laden…',
    btn_community: '+ Community-Modelle',
    btn_community_title: 'Eigene & Community-3D-Modelle oder Formate anderer Spiele laden',
    models_count: '{count} Modelle',
    tex_hq: 'HQ-Texturen',
    tex_base: 'Basis-Texturen',
    tex_wasm: 'WebAssembly · Client-Side',

    catalog_title: 'Modell-Katalog',
    btn_import: '+ Import',
    btn_import_title: 'Lokale Datei (.grp, .glb, .obj, .stl, .3mf, WoT, DCS) laden',
    cat_tanks: 'Panzer',
    cat_aircrafts: 'Flugzeuge',
    cat_helicopters: 'Helis',
    cat_ships: 'Schiffe',
    cat_community: 'Eigene',
    search_placeholder: 'Suchen… (z.B. E100, Tiger, F-16, Bismarck)',
    nation_all: 'Alle',
    loading_archives: 'Lade Modell-Archive…',
    loading_catalog: 'Lade Katalog…',
    empty_link_folder: 'Bitte oben einen Asset-Ordner verknüpfen oder Datei reinziehen.',
    empty_browser_mode: 'Klicke oben auf <strong>„Spiele-Ordner öffnen…“</strong> oder ziehe eine <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT-<code>.pkg</code> oder DCS-<code>.edm</code> Datei direkt ins Fenster!',
    empty_community: 'Noch keine eigenen Modelle. Ziehe eine <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT-<code>.pkg</code> oder DCS-<code>.edm</code> Datei hier rein!',
    empty_category: 'Keine Modelle in dieser Kategorie gefunden.',

    drop_title: '3D-Datei hier ablegen',
    drop_desc: 'Unterstützt: <code>.grp</code> (Dagor/Mods), <code>.glb</code>, <code>.gltf</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, <code>.primitives_processed</code>/<code>.pkg</code> (WoT), <code>.edm</code> (DCS)',
    loading_model: 'Lade 3D-Modell…',
    loading_vehicle: 'Lade {name}…',
    scanning_folder: 'Scanne Ordner nach 3D-Modellen…',
    welcome_title: 'Fahrzeug wählen oder Datei reinziehen',
    welcome_desc: 'Wähle links einen Panzer, ein Flugzeug oder ein Schiff — oder ziehe beliebige <code>.grp</code>, <code>.glb</code>, <code>.obj</code>, <code>.stl</code>, <code>.3mf</code>, WoT-<code>.pkg</code> oder DCS-<code>.edm</code> Dateien direkt per Drag &amp; Drop hier rein!',
    btn_welcome_import: '3D-Datei öffnen…',
    btn_welcome_community: 'Community-Modelle & Formate',

    paint_label: 'Lackierung',
    paint_bar_title: 'Lackierung wählen',
    paint_auto: 'Original-Spiel-Farbe (aus Spieldaten)',
    paint_dunkelgelb: 'Dunkelgelb',
    paint_panzergrau: 'Panzergrau',
    paint_olive_drab: 'Olive Drab',
    paint_soviet_4bo: '4BO Grün',
    paint_nato_green: 'NATO Grün',
    paint_desert_tan: 'Wüsten-Sand',
    paint_winter_white: 'Winter-Weiß',
    paint_primer_red: 'Grundierung Rot',

    shader_textured: 'Lackiert',
    shader_clay: 'Druck-Ton',
    shader_metal: 'Metall',
    shader_wireframe: 'Gitter',
    shader_normals: 'Normalen',
    btn_sharp_edges: 'Scharfe Kanten',
    btn_sharp_edges_title: 'Scharfe Panzerplatten-Kanten (Flat Shading)',
    btn_phys_tracks: '3D-Ketten',
    btn_phys_tracks_title: 'Echte 3D-Kettenglieder aus phys_tracks.grp laden (auch für 3D-Druck!)',
    lbl_lod: 'LOD',
    lod_max: 'LOD 0 (Max / Druck)',
    lod_n: 'LOD {n}',
    lbl_variant: 'Variante',
    variant_normal: 'Normal ({v})',
    variant_dmg: 'Beschädigt ({v})',
    variant_xray: 'Röntgen ({v})',
    cam_iso: 'Iso',
    cam_front: 'Vorne',
    cam_side: 'Seite',
    cam_top: 'Oben',
    cam_bottom: 'Unten',
    lbl_turret_quick: 'Turm',
    turret_quick_title: 'Turm drehen (Kanone & Räder im Tab „Bewegung“)',
    btn_build_plate: 'Druckbett',
    btn_build_plate_title: '250×250mm 3D-Druckbett einblenden',

    tab_print: '3D-Druck',
    tab_rig: 'Bewegung',
    tab_parts: 'Bauteile',

    print_header: '3D-Druck Export',
    badge_slicer_ready: 'Slicer-Ready',
    lbl_export_mode: 'Export-Modus',
    fmt_stl: 'STL',
    fmt_stl_title: 'Komplettes Modell in 1 STL-Datei',
    fmt_split: '2 Teile',
    fmt_split_title: '2 STLs in ZIP: Wanne & Turm getrennt',
    fmt_kit: 'Bausatz',
    fmt_kit_title: '6-Teile Modellbau-Bausatz (.ZIP): Wanne, Turm, Kanone, Laufwerk L/R & Zubehör getrennt',
    fmt_glb: 'GLB',
    fmt_glb_title: 'glTF 2.0 (.GLB) MIT echten Texturen — ideal für Blender, Windows 3D Viewer & Multicolor',
    fmt_obj: 'OBJ',
    fmt_obj_title: 'Wavefront OBJ mit allen Objekt-Gruppen',
    hint_split: 'Erstellt eine <strong>.ZIP</strong> mit 2 getrennten STLs (<code>wanne.stl</code> &amp; <code>turm.stl</code>), beide flach bei Z=0 — perfekt für einen physisch drehbaren Turm!',
    hint_kit: '<strong>6-Teile Modellbau-Bausatz (.ZIP):</strong> Zerlegt den Panzer automatisch in <code>01_wanne</code>, <code>02_turm</code>, <code>03_kanone</code>, <code>04/05_laufwerk_l/r</code> &amp; <code>06_zubehoer</code> inkl. <code>DRUCK_ANLEITUNG.txt</code> — massiv weniger Supports &amp; top Oberflächen!',
    hint_glb: '<strong>Texturiertes <code>.GLB</code> (glTF 2.0):</strong> Enthält alle echten Spiel-Texturen, Alpha-Ketten &amp; Pose — direkt öffnen in <strong>Blender</strong>, <strong>Windows 3D-Viewer</strong> oder <strong>Bambu Studio</strong>!',
    lbl_scaling: 'Skalierung',
    mode_ratio: 'Maßstab',
    mode_length: 'Länge (mm)',
    dim_length: 'Länge',
    dim_width: 'Breite',
    dim_height: 'Höhe',
    print_warning: 'Modell ist größer als 250 mm — ggf. Maßstab verkleinern oder im Slicer teilen.',
    chk_z_up: 'Z-Achse nach oben (Cura / Prusa / Bambu)',
    chk_ground: 'Flach auf Druckbett aufsetzen (Z = 0)',
    chk_apply_pose: 'Aktuelle Turm-/Kanonen-Pose übernehmen',
    chk_solidify: 'Dünne Wände verdicken (Solidify)',
    chk_solidify_title: 'Verdickt dünne, einseitige Spiel-Bleche (Schürzen, Luken) nach innen für sauberes Slicing',
    chk_flat_tracks: 'Laufwerk L/R flach auf Seite legen (weniger Supports)',
    chk_tilt_barrel: 'Kanonenrohr im 45°-Winkel ausrichten (stabiler Druck)',
    btn_hide_fragile_quick: 'Antennen / Dünnes aus',
    btn_toggle_tracks_quick: 'Ketten ein/aus',
    btn_toggle_weapons_quick: 'Waffen ein/aus',

    export_btn_stl: 'Als 3D-Druck-Datei (.STL) speichern',
    export_btn_split: 'Turm & Wanne getrennt (.ZIP) speichern',
    export_btn_kit: '6-Teile Bausatz (.ZIP) speichern',
    export_btn_glb: 'Texturiertes 3D-Modell (.GLB) speichern',
    export_btn_obj: 'Als 3D-Modell (.OBJ) speichern',
    export_working: 'Erstelle 3D-Druck-Datei…',

    rig_header: 'Bewegliche Teile',
    rig_none: 'Kein Modell',
    rig_summary: '{t} Turm · {g} Kanone · {w} Räder',
    rig_enable_title: 'Bewegliche Teile aktivieren',
    rig_enable_sub: 'Turm, Kanone & Räder über das Skelett drehen',
    rig_turret_yaw: 'Turm drehen (Yaw)',
    rig_auto_turret: 'Turm automatisch schwenken',
    rig_gun_pitch: 'Kanone neigen (Pitch)',
    rig_wheel_spin: 'Räder drehen',
    rig_auto_wheels: 'Fahr-Animation (Räder dauerhaft drehen)',
    btn_reset_pose: 'Pose auf 0° zurücksetzen',

    parts_header: 'Bauteile',
    btn_parts_all: 'Alle ein',
    btn_parts_none: 'Alle aus',
    btn_parts_tracks: 'Ketten',
    btn_parts_weapons: 'Waffen',
    btn_parts_fragile: 'Dünnes aus',
    part_search_placeholder: 'Bauteil filtern… (track, turret, gun, wheel)',
    parts_empty: 'Noch kein Modell geladen.',

    cat_hull: 'Wanne',
    cat_turret: 'Turm',
    cat_gun: 'Kanone',
    cat_track: 'Kette',
    cat_wheel: 'Rad',
    cat_optic: 'Optik',
    cat_decor: 'Detail',
    cat_weapon: 'Waffe',

    hud_tris: 'Dreiecke',
    hud_parts: 'Teile',
    hud_tracks: 'Ketten',

    modal_title: 'Community-Modelle & Unterstützte Formate',
    modal_desc: 'Ziehe beliebige 3D-Modelle einfach per <strong>Drag &amp; Drop</strong> ins Fenster — sie laufen 100 % lokal im Browser und können sofort skaliert und als <code>.STL</code> exportiert werden:',
    fmt_dagor_desc: 'Panzer, Flugzeuge, Schiffe, Enlisted & Community-Mods',
    fmt_std_desc: 'Alle Modelle von Printables, MakerWorld, Thingiverse & Sketchfab',
    fmt_wot_desc: 'Direkt aus WoT-Paketen & BigWorld-Dateien',
    fmt_dcs_desc: 'Unverschlüsselte Bodenfahrzeuge & Community-Mods',
    modal_links_title: 'Kostenlose Community-3D-Quellen:',
    btn_modal_file: 'Lokale Datei(en) jetzt öffnen…',
    btn_modal_dir: 'Ordner im Browser öffnen…',

    toast_invalid_folder: 'Ordner ungültig',
    toast_linked: 'Verknüpft: {count} Modelle gefunden!',
    toast_linked_loaded: 'Verknüpft: {count} Modelle geladen!',
    toast_folder_blocked: 'Kein Ordner geöffnet. Falls der Browser den Spielordner sperrt (z. B. Steam unter „Programme“), zieh den Ordner einfach aus dem Explorer in dieses Fenster.',
    toast_no_supported_folder: 'Keine unterstützten 3D-Dateien (.grp, .glb, .obj, .stl, .3mf, .pkg, .edm) in diesem Ordner gefunden.',
    toast_browser_linked: '{count} Modelle direkt im Browser verknüpft!',
    toast_no_supported_files: 'Keine unterstützte 3D-Datei gefunden (.grp, .glb, .gltf, .obj, .stl, .3mf, .primitives_processed, .pkg, .edm).',
    toast_files_loaded: '{count} Datei(en) geladen!',
    toast_error: 'Fehler: {msg}',
    toast_fragile_hidden: '{count} dünne/fragile Kleinteile ausgeblendet.',
    toast_no_fragile: 'Keine typischen Antennen/Kleinteile gefunden.',
    toast_no_tracks: 'Dieses Modell hat keine separaten Ketten.',
    toast_tracks_hidden: 'Ketten ausgeblendet.',
    toast_tracks_shown: 'Ketten eingeblendet.',
    toast_no_weapons: 'Dieses Modell hat keine Außenlasten / Pylone.',
    toast_weapons_hidden: 'Bewaffnung / Pylone ausgeblendet.',
    toast_weapons_shown: 'Bewaffnung / Pylone eingeblendet.',
    toast_exported: 'Exportiert: {name} ({size} MB)',
    toast_export_failed: 'Export fehlgeschlagen: {msg}',
    err_file_access: 'Dateizugriff nicht möglich.',
    err_unknown_fmt: 'Unbekanntes Format: .{ext}',
    err_no_geom: 'Keine 3D-Geometrie in dieser Datei gefunden.',
  },
};

let currentLang = 'en';
try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && TRANSLATIONS[saved]) currentLang = saved;
} catch (_) {
  // ignore storage errors
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (!TRANSLATIONS[lang]) return;
  currentLang = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch (_) {}
  applyI18nToDOM();
}

export function t(key, vars = null) {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.en;
  let str = dict[key] ?? TRANSLATIONS.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}

export function applyI18nToDOM() {
  document.documentElement.lang = currentLang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === currentLang);
  });
}
