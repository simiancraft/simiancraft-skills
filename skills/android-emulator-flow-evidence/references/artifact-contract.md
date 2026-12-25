---
title: Artifact contract
summary: the directory layout, names, and formats of the flow-evidence bundle this skill emits, the seam the publishing skill reads
status: complete
sources:
  - "formats are the capture tools' outputs: PNG (adb shell screencap -h: '-p: save the file as a png.' on the API 30 and API 34 images, '-p: outputs in png format.' on the API 36 image) and MP4 (adb shell screenrecord --help: 'Records the device's display to a .mp4 file'); the layout and naming below are conventions this skill defines"
---

# Artifact contract

Reference for **android-emulator-flow-evidence**. This skill produces a **flow-evidence
bundle**: a directory with a known shape that a consumer can read without being told
where anything is. The bundle is the seam between capturing evidence and publishing it;
keep it stable.

## The bundle layout

```
<flow-name>/
  manifest.json          # the index; see flow-manifest.md
  screenshots/
    01-launch.png        # zero-padded step number + state label
    02-signed-in.png
  video/
    flow.mp4             # optional; present only if a recording was made and decodes
```

- **`<flow-name>/`**: one directory per flow, named for the flow (kebab-case), not for a
  date or a run id.
- **`manifest.json`**: required; ties steps to artifacts and declares every gap.
- **`screenshots/`**: the per-step PNGs (`screenshots.md`), named `NN-label.png`, where
  `NN` is the step's `index` in the manifest.
- **`video/`**: optional; the MP4 from `adb shell screenrecord` (`video.md`).

Nothing else belongs in the bundle: no recorder log, no frame sheet, no empty or damaged
capture. A consumer may treat any file it finds as evidence.

## The formats are fixed

- Screenshots are **PNG** (`screencap -p`).
- The recording is **MP4**, H.264 video with no audio track (`screenrecord`).
- The manifest is **JSON** with the shape in `flow-manifest.md`.

The formats come from the capture tools. The layout, the directory names, and the
`NN-label` naming are conventions this skill defines.

## What a consumer can rely on

- Every path in the manifest is relative to the bundle root and resolves to a non-empty
  file, or is `null` with a stated reason.
- Every step of the flow appears in `steps[]` in order, including the ones with no
  artifact.
- `verified: true` means a person or an agent opened that file and saw the expected
  state; it does not mean a tool compared pixels.
- `deviceOnly` lists what the emulator could not establish.

`flow-manifest.md` has a check for the first of these: it reports a path that does not
resolve and a `null` with no reason. Nothing in the files can confirm the second; a step
left out of the manifest together with its screenshot leaves no trace, so that one rests
on whoever wrote the manifest.

The layout and the core fields (`flow`, `steps[]` with `index`, `action`, `artifact`,
`expected`, and `verified`, then `video` and `deviceOnly`) match the bundle
**ios-simulator-flow-evidence** emits, so one consumer reads both. This bundle differs in
three places: `device` carries `serial`, `avd`, and `sdk`; an `artifact` or `video` may
be `null`; and `gap` and `videoGap` give the reason.

## This skill produces; it does not publish

Producing a bundle to this contract is the whole job. Storing it, embedding it in a pull
request, and rendering it are the separate **prove-work-on-github** skill's job. Emit the
bundle and stop.

## See also

- `flow-manifest.md`: the `manifest.json` fields, the gap states, and the check.
- `screenshots.md`: the PNG sequence and its naming.
- `video.md`: the MP4 recording and its constraints.
