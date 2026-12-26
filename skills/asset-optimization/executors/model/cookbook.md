---
title: Model - cookbook
status: draft
---

# Model: cookbook

Entries follow the rubric in [`../../cookbook.md`](../../cookbook.md). The optimize recipe (Draco and WebP), the
validate recipe, and the load test carry a **Verified** line from the smoke batch
([`../../smoke.md`](../../smoke.md)); the rest are unverified until measured. Greenfield; verify subcommands
and flags against your installed versions before trusting them.

### Inspect a glTF or GLB (no change)
**For** seeing where the weight is (geometry vs textures) before choosing a pass. **Validate** n/a. **Gains** none.
```sh
gltf-transform inspect IN.glb
```

### Optimize a GLB, geometry and textures (lossy)
**For** web delivery where the loader supports Draco. **Validate** `gltf_validator OUT.glb`, then the load test below; load in the target runtime. **Gains** measured 86.8% (97,396 to 12,848 bytes) on [`fixtures/torus-knot.glb`](../../fixtures/torus-knot.glb); est large on textured models (textures dominate).
**Verified** gltf-transform 4.5.1, gltf_validator 2.0.0-dev.3.10 ([`../../smoke/model.case.mjs`](../../smoke/model.case.mjs)).
```sh
gltf-transform optimize IN.glb OUT.glb --compress draco --texture-compress webp
```
> Caveat: the runtime loader must register the Draco decoder and read `EXT_texture_webp` (and KTX2, if used), or OUT will not load; both extensions are written as required. Keep an uncompressed source for editing.
>
> Caveat: only `--compress draco --texture-compress webp` is verified. At gltf-transform 4.5.1 `optimize --help` lists `--texture-compress` as `ktx2`, `webp`, `avif`, `auto`, or `false`, and `--compress` as `draco`, `meshopt`, `quantize`, or `false`; the other values are unrun here, and `ktx2` needs KTX-Software installed.

### Validate a GLB against the glTF spec (no change)
**For** the validate gate after any pass. **Validate** n/a; it exits non-zero when it finds an error. **Gains** none.
**Verified** gltf_validator 2.0.0-dev.3.10 ([`../../smoke/model.case.mjs`](../../smoke/model.case.mjs)).
```sh
gltf_validator IN.glb
```
> Caveat: the release binary is `gltf_validator`, with an underscore; neither the 2.0.0-dev.3.10 release nor the npm package `gltf-validator` (a library) installs a `gltf-validator` command. It writes `IN.glb.report.json` beside the asset (`-o` prints the report instead), and it has no version flag: run bare, it prints its version and usage and exits 1.
>
> Caveat: it cannot look inside Draco data. A GLB whose Draco payload was overwritten still validated with 0 errors (2.0.0-dev.3.10 reports `UNSUPPORTED_EXTENSION` as an info), and an unreadable WebP texture was a warning, not an error. Validation alone does not prove a compressed GLB loads; run the load test.

### Load test a compressed GLB by decoding it (no change to IN)
**For** proving Draco geometry and WebP textures decode, without a runtime. **Validate** `gltf_validator OUT.glb`: the report lists no extension, and the vertex count, triangle count, and image sizes are the decoded ones. **Gains** none; OUT is a scratch file, larger than IN.
**Verified** gltf-transform 4.5.1, gltf_validator 2.0.0-dev.3.10 ([`../../smoke/model.case.mjs`](../../smoke/model.case.mjs)).
```sh
gltf-transform png IN.glb OUT.glb --formats webp
```
> Reads IN through the Draco decoder, decodes each WebP texture to PNG, and writes the result uncompressed (gltf-transform 4.5.1 warns "Decoded KHR_draco_mesh_compression"). A Draco or WebP payload that does not decode fails the command. This is a decode check, not a render: it does not replace loading in the target runtime.

### Aggressive one-shot, meshopt and KTX2 (lossy)
**For** maximum compression where the runtime supports meshopt. **Validate** `gltf-validator`; load test. **Gains** est large.
```sh
gltfpack -i IN.glb -o OUT.glb -cc -tc
```

### Compress textures only to KTX2 (lossy)
**For** when geometry is fine but textures are heavy. **Validate** load test. **Gains** est large on textured models.
```sh
gltf-transform etc1s IN.glb OUT.glb        # ETC1S for size; uastc for higher quality
```
> See also [`../raster/cookbook.md`](../raster/cookbook.md) to optimize a texture source image before repacking.
