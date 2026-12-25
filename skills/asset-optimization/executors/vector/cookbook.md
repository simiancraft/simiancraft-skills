---
title: Vector - cookbook
status: draft
---

# Vector: cookbook

Entries follow the rubric in [`../../cookbook.md`](../../cookbook.md). The SVGO minify recipe and the resvg
render check carry a **Verified** line from the smoke batch ([`../../smoke.md`](../../smoke.md)); the rest are
unverified until measured.

### Minify an SVG (render-preserving)
**For** any web SVG; strips editor cruft and simplifies paths. **Validate** render before and after with resvg, then `compare -metric AE before.png after.png diff.png`. **Gains** measured 69.6% (5,010 to 1,524 bytes) on [`fixtures/flat-icon.svg`](../../fixtures/flat-icon.svg); est large on tool-exported SVGs, small on hand-tight ones.
**Verified** svgo 4.1.0, resvg 0.51.0, ImageMagick 7.1.2-18 ([`../../smoke/vector.case.mjs`](../../smoke/vector.case.mjs)).
```sh
svgo --multipass --config svgo.config.mjs IN.svg -o OUT.svg
```
with a conservative `svgo.config.mjs` that protects external references:
```js
export default { multipass: true, plugins: [{ name: 'preset-default', params: { overrides: {
  cleanupIds: false,      // SVGO cannot see ids referenced from external CSS or JS
} } }] };
```
> Not strictly lossless: default float and path precision rounding is render-preserving, not bit-exact. `cleanupIds: false` is required whenever ids are referenced from outside the file.
>
> Caveat: this config is for svgo 4, whose `preset-default` no longer removes the `viewBox`. On svgo 3 (run on 3.3.5) the same config drops the `viewBox`, and the smoke case fails that output; add `removeViewBox: false` to the overrides there. On svgo 4.1.0 that override is ignored with "You are trying to configure removeViewBox which is not part of preset-default".
>
> Caveat: rounding can move an antialiased edge. Rounding a circle's center from `63.999998,32.000001` to `64,32` changed one pixel of a 96x96 resvg render by 10 of 255 (svgo 4.1.0, resvg 0.51.0), which `compare -metric AE` counts as a difference; look at `diff.png` before keeping a result with a nonzero count.

### Minify a directory of SVGs (lossless)
**For** an icon set. **Validate** spot-render a few. **Gains** est per-file; report a total.
```sh
svgo --multipass -f ./icons -o ./icons-min
```

### Render an SVG to PNG for a regression check (no change to SVG)
**For** proving a minify pass did not alter rendering. **Validate** `compare -metric AE before.png after.png diff.png` prints the count of differing pixels and exits 0 only when it is zero. **Gains** n/a.
**Verified** resvg 0.51.0, ImageMagick 7.1.2-18 ([`../../smoke/vector.case.mjs`](../../smoke/vector.case.mjs)).
```sh
resvg IN.svg OUT.png
```

### Trace a bitmap logo to SVG (lossy)
**For** turning a high-contrast raster logo or line-art into scalable vector. **Validate** eyeball vs source. **Gains** n/a (conversion); usually smaller and now scalable.
```sh
convert IN.png -threshold 50% IN.pbm && potrace IN.pbm -s -o OUT.svg
```
> Caveat: logos and line art only, not photographs. See also [`../raster/cookbook.md`](../raster/cookbook.md) for a photographic source.
