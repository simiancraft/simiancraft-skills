---
title: Vector - size expectations
status: draft
---

# Vector: size expectations

Data-driven. Populate from real runs. Do not record an unmeasured number.

| Source | Tool + settings | Before | After | Savings | Notes |
|--------|-----------------|--------|-------|---------|-------|
| flat icon, hand-written in the shape of an Inkscape export ([`fixtures/flat-icon.svg`](../../fixtures/flat-icon.svg)) | `svgo --multipass --config svgo.config.mjs`, config with `cleanupIds: false` | 5,010 | 1,524 | 69.6% | **measured** smoke run (svgo 4.1.0, resvg 0.51.0, ImageMagick 7.1.2-18); resvg renders of source and output are pixel-identical (`compare -metric AE`: 0) |
| _e.g. Figma-exported icon_ | `svgo --multipass` | _TBD_ | _TBD_ | _TBD_ | editor cruft dominates |
| … | | | | | |

Qualitative expectation (confirm with data): SVGs exported from design tools carry heavy editor
metadata and over-precise coordinates, so the first minify pass often removes a lot; a hand-authored,
already-tight SVG has little left to give.
