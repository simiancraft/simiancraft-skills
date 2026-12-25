---
name: android-emulator-flow-evidence
description: >-
  Capture proof of a flow already driven on the Android emulator: one inspectable
  screenshot per step, a screen recording made with adb shell screenrecord (start,
  stop, and retrieval), and a manifest tying each step to its artifact, with every
  gap written down and an honest list of what emulator evidence cannot establish
  (device performance, sound, a real camera or radio, anything outside the Android
  display). Produces a bundle to a contract; publishing it is another skill's job.
  Sits beside android-emulator-harness; project-agnostic. Use for "capture evidence
  of an Android flow", "record the emulator", or "what does this emulator run prove".
status: complete
sources:
  - "Installed tool output: adb shell screenrecord --help and adb shell screencap -h on the emulator, adb help, and emulator -help-<option>; each reference file carries the per-command provenance"
  - "emulator -help-camera-back, -help-netspeed, and -help-gpu (the camera emulation modes, network throttling, and the renderer names)"
  - https://developer.android.com/tools/adb (screencap, screenrecord and its stated limitations)
  - https://developer.android.com/studio/run/emulator-console (gsm call, sms send, geo fix, and sensor set as simulated input)
  - https://developer.android.com/studio/run/emulator-acceleration (software rendering; "runs best if it can use your machine's hardware")
  - https://developer.android.com/reference/android/view/WindowManager.LayoutParams (FLAG_SECURE)
---

# Android Emulator Flow Evidence (extraction, not publishing)

Owns getting proof OUT of an emulator run. **android-emulator-harness** boots the
emulator, installs the app, and drives the flow; this skill starts where a flow can
already be driven and packages what it showed. The separate **prove-work-on-github**
skill publishes the result; the seam is `references/artifact-contract.md`.

Every command uses `$ADB` from the variable block in **android-emulator-harness**
`references/prerequisites.md`. Add `-s emulator-<port>` when more than one device is
attached.

## The three artifact kinds

1. **A sequence of screenshots** (`references/screenshots.md`): one PNG per step that
   changes the screen, each one opened and checked against the state it claims. The
   capture command is the harness's own screenshot step; this skill adds the naming and
   the check. The default, most reviewable evidence.
2. **A recording** (`references/video.md`): the whole flow as one MP4 from
   `adb shell screenrecord`, started before the flow, stopped with an interrupt, and
   pulled only after the recorder has exited. Read its constraints before relying on it:
   a time limit that differs by system image, no sound, and a frame count that follows
   screen changes, not the clock.
3. **A manifest** (`references/flow-manifest.md`): a JSON index tying each step to its
   artifact and the state it proves, so a reviewer can read the bundle without re-running
   the flow. It is also where missing evidence is reported.

## Missing evidence is written down, never left out

A step whose screenshot failed, a screenshot that shows the wrong screen, a recording
that would not decode: each one stays in the manifest as a named gap with its reason
(`references/flow-manifest.md`). A bundle that drops the step instead reads as a shorter
flow that fully passed, which is a false account of the run.

## What emulator evidence cannot establish

A bundle from the emulator proves **UI, navigation, wiring, and state** on the system
image that ran. It does not establish:

- **Device performance or frame rate.** The harness boots a software renderer
  (`-gpu swiftshader_indirect`; see **android-emulator-harness**
  `references/lifecycle.md`), and Android's emulator documentation says the emulator
  "runs best if it can use your machine's hardware". The timing in a recording is the
  host's. A recording is not a frame-rate measurement in any case: its frame count
  follows how often the screen changed (`references/video.md`).
- **Sound.** `screenrecord` records no audio, and the harness boots with `-no-audio`.
- **A real camera or microphone.** The emulator's cameras are emulated: a software
  camera, a host webcam, a virtual scene, or a file (`emulator -help-camera-back`). What
  the app did with the frames it was fed is proven; how it behaves with a real sensor is
  not.
- **A carrier, a radio, or a real place.** Calls, SMS, location, and sensor values reach
  the emulator as simulated input from its console, and network speed and delay are
  emulated (`emulator -help-netspeed`). The app's handling of that input is proven; the
  delivery of a real call or message, a real fix, and real network conditions are not.
- **Anything outside the Android display.** `screencap` and `screenrecord` capture what
  Android renders; the emulator's own window, toolbar, and Extended controls are never
  in the image (**android-emulator-harness** `references/emulator-ui.md`).
- **A window marked secure, possibly.** Android documents `FLAG_SECURE` as "preventing
  it from appearing in screenshots or from being viewed on non-secure displays". No
  secure window was captured while this skill was written, so what `screencap` and
  `screenrecord` return for one is unverified here; look at the image before a step
  that shows such a screen is called proven.

If a flow's proof depends on one of these, name it in the manifest's `deviceOnly` list
(`references/flow-manifest.md`). It is a **device pass**, not something this bundle
covers.

## Where to go

- `references/screenshots.md`: the per-step PNG sequence and the look that makes one proof.
- `references/video.md`: starting, stopping, and pulling a recording, and its constraints.
- `references/flow-manifest.md`: the step-to-artifact manifest, its gap states, and a
  check that resolves every path.
- `references/artifact-contract.md`: the bundle layout a consumer reads.

## Out of scope

- Booting, installing, and driving the flow, and the logcat gate that decides pass or
  fail: **android-emulator-harness**. A bundle shows what the screen did; it does not
  replace that gate.
- Publishing or presenting the bundle: **prove-work-on-github**.
- Shrinking a recording for a pull request: **asset-optimization**.
