---
title: Model - size expectations
status: draft
---

# Model: size expectations

Data-driven and greenfield. Populate from real runs. Do not record an unmeasured number.

| Source | Tool + settings | Before | After | Savings | Loads? | Notes |
|--------|-----------------|--------|-------|---------|--------|-------|
| generated torus knot: 1,261 vertices and 2,304 triangles as float32 attributes, one 128x128 PNG base color texture ([`fixtures/torus-knot.glb`](../../fixtures/torus-knot.glb)) | `gltf-transform optimize --compress draco --texture-compress webp` | 97,396 | 12,848 | 86.8% | yes: the output validates (0 errors, 0 warnings); its Draco geometry and WebP texture decode to a plain GLB that validates (0 errors, 0 warnings), with 1,261 vertices, 2,304 of the source's 2,304 triangles, and the 128x128 texture | **measured** smoke run (gltf-transform 4.5.1, gltf_validator 2.0.0-dev.3.10); lossy: Draco quantizes the geometry and WebP re-encodes the texture |
| _e.g. GLB with 2K textures_ | `gltf-transform optimize (draco + ktx2)` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | textures dominate |
| _same source_ | `gltfpack -cc -tc` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | aggressive |
| … | | | | | | |

Qualitative expectation (confirm with data): geometry compression (Draco/meshopt) helps, but the
dominant win on a textured GLB is almost always KTX2 texture supercompression.
