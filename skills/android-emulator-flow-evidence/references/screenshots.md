---
title: Screenshot evidence
summary: one PNG per driven step, taken with the harness's screenshot step, named so the sequence reads as the flow, and opened and checked before it counts as proof
status: complete
sources:
  - "adb shell screencap -h on a booted emulator (-p saves a PNG; with no file name the image goes to standard output)"
  - "file(1) on the captured PNGs, and screencap run while screenrecord was recording, on emulator 37.3.10 with google_apis images for API 30 (x86), API 34, and API 36 (x86_64), booted as the harness's lifecycle reference prescribes"
  - https://developer.android.com/tools/adb (screencap; exec-out for raw data)
---

# Screenshot evidence

Reference for **android-emulator-flow-evidence**. A sequence of stills is the default,
most reviewable proof of a flow: one PNG per meaningful step, each checked to show the
state it claims. This file is the evidence discipline; the capture itself is the
harness's.

## Capture with the harness's screenshot step

Take each still exactly as **android-emulator-harness** does in its Assert step (step 5
of its loop), written straight into the bundle under the name this file gives it:

```bash
mkdir -p sign-in/screenshots
$ADB exec-out screencap -p > sign-in/screenshots/01-launch.png
```

Do not swap in another capture path for evidence. `screencap` reads the Android display,
so the picture is the same whether the emulator has a window or not, and it never
includes the emulator's own toolbar (**android-emulator-harness**
`references/emulator-ui.md`).

A still can be taken while a recording runs: `screencap` returned a full PNG while
`screenrecord` was recording on all three images above, in nine recordings. Eight of the
nine decoded in full afterward. The ninth is the damaged API 30 recording described in
`video.md`; four later API 30 recordings with stills decoded in full, so the still was
not shown to be its cause.

## One PNG per step

Capture after each step that changes the screen, once the screen has settled: after the
Maestro assertion that waits for the new state, not on a fixed sleep. A still taken
mid-transition proves neither state.

## Name shots so the sequence is the story

Use a zero-padded step number plus a state label, so a directory listing reads as the
flow:

```
01-launch.png
02-signed-in.png
```

The number gives order and must equal the step's `index` in the manifest
(`flow-manifest.md`); the label says which state the shot claims.

## Check the file is an image before you look at it

A failed capture still leaves a file: the shell creates `01-launch.png` before `adb`
runs, so an `adb` error leaves it empty. Two checks, both on the host:

```bash
test -s sign-in/screenshots/01-launch.png && file sign-in/screenshots/01-launch.png
# sign-in/screenshots/01-launch.png: PNG image data, 1080 x 2400, 8-bit/color RGBA, non-interlaced
```

The dimensions are the display's (1080 x 2400 for the `pixel_6` definition the harness
creates). An empty file, or one `file` does not call PNG image data, is a missing
artifact: record it as one (`flow-manifest.md`), and do not keep the file in the bundle.

## Open every shot and check the state

A PNG is proof only once you have looked at it and seen the concrete thing the step was
supposed to produce: the right screen, the expected row, the signed-in name. Do not
assume the tap landed. A green Maestro run with a screenshot of the wrong screen is a
false pass.

Record the result in the manifest's `verified` field as you go. When the shot shows
something else, keep the shot, set `verified` to `false`, and write what it shows
instead in `gap`; that image is the evidence of the failure.

## See also

- **android-emulator-harness**: its Assert step (the screenshot command and the logcat
  gate) and `references/emulator-ui.md` (what the Android display includes).
- `flow-manifest.md`: tying each PNG to its step, and recording a gap.
- `video.md`: a recording, when the proof is motion between two states.
