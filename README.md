# Armor Foundry

**[Try it live](https://regard2462.github.io/armor-foundry/)**: the Tanks list includes four demo models (Tiger I, Panther, T-34-85, M4A4 Sherman) to try the viewer and the print export right away.

![Viewer](docs/viewer.jpg)
![Wireframe view](docs/wireframe.jpg)


**Universal 3D Vehicle Viewer, Articulation Studio & 3D-Print Exporter** — works **100% in the browser (GitHub Pages, zero download)** OR as a **local desktop web server** with full texture extraction.

## Supported Formats & Games

| Format / Source | Support | Notes |
| --- | --- | --- |
| **Dagor Engine `.grp`** (Tanks, Aircraft, Ships, Enlisted & Community Mods) | Full (Local + Browser WASM) | Rigid & skinned meshes (including tracks), UVs, LODs, variants & full skeleton rig |
| **Standard 3D** (`.glb`, `.gltf`, `.obj`, `.stl`, `.3mf`) | Full (Drag & Drop) | Printables, MakerWorld, Thingiverse, Sketchfab community models |
| **World of Tanks** (`.primitives_processed`, `.primitives`, `.pkg`) | Full (Client-Side) | BigWorld binary primitives & ZIP packages |
| **DCS World** (`.edm`) | Unencrypted / Mods | Unencrypted ground vehicles & community mods (encrypted commercial modules are skipped safely) |

## Features

- **Zero-Download GitHub Pages Mode:** Runs completely client-side via Three.js + WebAssembly (`ooz-wasm`, `fflate`, `fzstd`). Visitors open your GitHub Pages link, pick their local asset folder or drag-and-drop any supported 3D file, and export print-ready STLs — nothing is ever uploaded to a server.
- **Full Local Server Mode:** Auto-scans Tanks, Aircraft, Ships, and your `models/` folder, plus (with `daKernel-dev.dll`) decodes `.dxp.bin` (`DxP2`/`DDSx`) diffuse + AO textures with 8 selectable paint presets.
- **Articulated Skeleton Rig (Toggleable):** Rotate turrets (`-180°` to `+180°`), elevate guns (`-15°` to `+45°`), and spin road wheels manually or animated.
- **3D-Print Export Studio:** Binary `.STL`, `.OBJ`, or **Split Turret & Hull (`.ZIP`)** with scale presets (`1:35`–`1:700`), custom mm length, Z-up orientation, Z=0 build-plate grounding, posed export, and 250×250 mm print-bed preview.

## Loading Your Own Game Files

1. Open the app and select your game folder, or drop the folder (or single `.grp` files from `content/base/res/tanks`) onto the page.
2. Browsers refuse folders inside `C:\Program Files`. If your game is installed there, use drag & drop or copy the `.grp` files somewhere else first.
3. Pick a vehicle, set the scale and export. Aircraft and helicopters packed in `air.grp` / `heliaircrafts.grp` are listed individually.
4. Community models work too: unpack the `.zip` and drop its folder onto the page. The models belong to their authors, so check their terms before sharing prints or files.
5. Vehicles with several turrets: pick a turret in the “Rigging” tab (or next to the turret slider) to turn it and raise its guns on its own.

## Hosting on GitHub Pages (No Download for Users!)

1. Create a new GitHub repository (e.g. `armor-foundry`) and push this folder:
   ```bash
   git remote add origin https://github.com/<your-username>/armor-foundry.git
   git push -u origin main
   ```
2. On GitHub, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. The included `.github/workflows/pages.yml` automatically deploys `static/` to `https://<your-username>.github.io/armor-foundry/`.

## Downloads

Ready-made builds are attached to the [latest release](https://github.com/regard2462/armor-foundry/releases/latest): `ArmorFoundry.exe` (Windows) and `ArmorFoundry-linux` (Linux, `chmod +x` first). They start the local server and open your browser; then select your own game folder in the app. Game files are never included. Print exports thicken thin walls (0.8 mm) and orient every shell outward by default, so slicers such as PrusaSlicer accept them directly.

## Running Locally (Full Mode with HQ Textures)

```bash
pip install -r requirements.txt
python app.py
```

Models load with the open-source `pyooz` and `zstandard` decoders. Original HQ textures additionally need `daKernel-dev.dll` in `lib/` (see `lib/README.txt`); without it, paint presets are used. Or double-click `start.bat` on Windows and open `http://127.0.0.1:5178`.

## Tests

```bash
pip install -r requirements.txt pytest
python -m pytest tests
```

The tests build small synthetic `.grp` archives; no game files are needed.

## License

AGPL-3.0-or-later. The demo models in `static/examples/` come from [Spring: 1944](https://github.com/spring1944/spring1944) and are licensed CC BY-NC 3.0 (see [CREDITS.txt](static/examples/CREDITS.txt)).
