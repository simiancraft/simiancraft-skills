---
title: Flow manifest
summary: the manifest.json that ties each driven step to its artifact and the state it proves, the three states a step can be in, how missing evidence is reported, and a check that resolves every path
status: complete
sources:
  - "the manifest is a convention this skill defines; its paths point at the formats in artifact-contract.md (PNG, MP4)"
  - "adb help (get-serialno), adb emu avd name, and adb shell getprop ro.build.version.sdk on a booted emulator (the device fields)"
  - "jq 1.8.1 on the host for the check; an external tool that is not part of the Android toolchain (https://jqlang.org/manual/)"
---

# Flow manifest

Reference for **android-emulator-flow-evidence**. The manifest is the bundle's index: a
small JSON file that lets a reviewer (or the **prove-work-on-github** skill) see what
each artifact proves **without re-running the flow**, and what the bundle does not
prove. It lives at the bundle root as `manifest.json` (`artifact-contract.md`).

## The shape

```json
{
  "flow": "sign-in",
  "device": { "serial": "emulator-5554", "avd": "harness", "sdk": 34 },
  "steps": [
    {
      "index": 1,
      "action": "launch the app",
      "artifact": "screenshots/01-launch.png",
      "expected": "the sign-in screen",
      "verified": true
    },
    {
      "index": 2,
      "action": "enter the credentials and tap Sign in",
      "artifact": "screenshots/02-signed-in.png",
      "expected": "the home screen with the signed-in user's name",
      "verified": true
    }
  ],
  "video": "video/flow.mp4",
  "deviceOnly": ["push delivery"]
}
```

## The fields

- **`flow`**: the flow name, matching the bundle directory.
- **`device`**: what the flow ran on. `serial` is `$ADB get-serialno`, `avd` is the first
  line of `$ADB emu avd name`, and `sdk` is `$ADB shell getprop ro.build.version.sdk`.
  The API level belongs here because the recorder's limits differ by image (`video.md`).
- **`steps[]`**: one entry per driven step, in order, numbered from 1:
  - **`index`**: the step's order, equal to the `NN` prefix of its screenshot.
  - **`action`**: what was driven (the launch, tap, entry, or gesture).
  - **`artifact`**: the bundle-relative path to that step's screenshot, or `null`.
  - **`expected`**: the concrete state the step should produce.
  - **`verified`**: `true` only when someone opened the artifact and saw `expected`
    (`screenshots.md`).
  - **`gap`**: required whenever `verified` is not `true`, and absent when it is; the
    reason, in a sentence.
- **`video`**: the bundle-relative path to the recording; see the three cases below.
- **`videoGap`**: required whenever `video` is `null`, and absent otherwise; the reason
  the recording is unusable, in a sentence.
- **`deviceOnly`**: the parts of the flow an emulator cannot establish (the list in
  `SKILL.md`). Naming them keeps the bundle from implying coverage it does not have.

## How missing evidence is reported

Every step stays in the manifest whatever happened to its artifact. A step is in exactly
one of three states:

| State | `artifact` | `verified` | `gap` |
|---|---|---|---|
| Proven | a path to a file in the bundle | `true` | absent |
| Captured, not proven | a path to a file in the bundle | `false` | what the image shows instead, or that nobody has looked |
| Missing | `null` | `false` | why there is no file |

A missing step, written out:

```json
{
  "index": 2,
  "action": "enter the credentials and tap Sign in",
  "artifact": null,
  "expected": "the home screen with the signed-in user's name",
  "verified": false,
  "gap": "screencap left an empty file; adb reported device 'emulator-5554' not found"
}
```

The recording has the same three cases, and they must not blur:

- **No recording was attempted:** leave the `video` key out.
- **A recording is in the bundle:** `"video": "video/flow.mp4"`.
- **A recording was attempted and is unusable:** `"video": null` plus a `videoGap`
  sentence, for example `"decoded 57 of 66 frames; ffprobe reported Invalid NAL unit size"`,
  or `"the recorder reached its 180-second limit before step 2"`. Do not ship the
  unusable file.

Never delete a step, renumber around one, or point two steps at the same file to make a
bundle look whole. `null` with a reason is a complete, honest answer; a path to a file
that does not show the state is not.

## Check the bundle against its manifest

Run from the bundle root. The first three checks find a bundle that contradicts its
manifest, the fourth a manifest that contradicts itself, and the last prints the gaps
the manifest declares.

```bash
cd sign-in

# 1. Every path the manifest names is a non-empty file in the bundle. Both tests are
#    needed: -s alone is true for a directory, and -f alone for an empty file.
jq -r '[.steps[].artifact, .video] | map(strings) | .[]' manifest.json |
  while read -r path; do
    [ -f "$path" ] && [ -s "$path" ] ||
      echo "BROKEN: the manifest names $path; the bundle has no such file"
  done

# 2. Every screenshot is named for its own step.
jq -r '.steps[] | .index as $i | select(.artifact != null)
  | select(.artifact | test("^screenshots/0*\($i)-[^/]+[.]png$") | not)
  | "BROKEN: step \($i) points at \(.artifact)"' manifest.json

# 3. Every screenshot in the bundle is named by a step.
[ -d screenshots ] && ls screenshots | while read -r file; do
  jq -e --arg path "screenshots/$file" 'any(.steps[]; .artifact == $path)' \
    manifest.json > /dev/null || echo "BROKEN: no step names screenshots/$file"
done

# 4. No step is verified without an artifact or beside a gap, and a videoGap stands
#    only beside a null video.
jq -r '(.steps[] | select(.verified == true)
    | (select(.artifact == null) | "BROKEN: step \(.index) is verified with no artifact"),
      (select(.gap != null) | "BROKEN: step \(.index) is verified and carries a gap")),
  (select(.videoGap != null and (has("video") and .video == null | not))
    | "BROKEN: videoGap is set and video is not null")' manifest.json

# 5. What the manifest says is not proven.
jq -r '(.steps[] | select(.verified != true)
    | "GAP: step \(.index) \(if .artifact then "not proven" else "missing" end): \(.gap // "NO REASON GIVEN")"),
  (select(has("video") and .video == null) | "GAP: video: \(.videoGap // "NO REASON GIVEN")"),
  ((.deviceOnly // [])[] | "DEVICE ONLY: \(.)")' manifest.json
```

- **No output** means every step the manifest lists is marked proven and names a file,
  the paths resolve, no gap is declared, and nothing is declared device-only.
- **A `BROKEN` line** means the bundle and its manifest disagree, or the manifest
  disagrees with itself. Fix the bundle or the manifest before handing it on; a consumer
  cannot tell which one is wrong.
- **A `GAP` or `DEVICE ONLY` line** is the honest report. It travels with the bundle, and
  whoever presents the evidence carries it forward. `NO REASON GIVEN` means a gap was
  recorded without its `gap` sentence; write it.

The check reads only what the manifest and the directory say, so two things stay with
whoever wrote the manifest:

- **Whether a PNG shows the expected state.** That is the look `verified` records.
- **Whether every step of the flow is listed.** A step deleted from the manifest is
  reported only if its screenshot is left behind. Deleted together with its screenshot,
  or renumbered around with the files renamed to match, it prints nothing.

## Why it earns its place

The manifest is what turns a folder of PNGs into evidence: it states what each shot was
supposed to show, whether it did, and what was never captured. Write it as you capture,
not after, so `expected` is the intent of the step and not a description fitted to the
image.

## See also

- `artifact-contract.md`: where the manifest sits in the bundle.
- `screenshots.md`: the look that `verified` records.
- `video.md`: the decode check behind a `videoGap`.
- **android-emulator-harness** `references/lifecycle.md`: the `emulator-<port>` serial.
