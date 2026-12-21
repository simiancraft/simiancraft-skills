---
title: Video evidence
summary: recording a driven flow with adb shell screenrecord (start, a scripted stop, and retrieval after the recorder exits), a decode check on the pulled file, and the recorder's constraints
status: complete
sources:
  - "adb shell screenrecord --help on emulator 37.3.10 with google_apis images: v1.3 on API 30 (x86) and API 34 (x86_64), v1.4 on API 36 (x86_64)"
  - "Runs on those three images, booted as the harness's lifecycle reference prescribes: recordings started with --verbose, stopped with pkill -INT on the device or with SIGINT to the host adb client, pulled with adb pull, and decoded on the host"
  - "The host-side interrupt sent from bash 5.3.9 scripts with and without set -m, with the adb client's SigIgn mask read from /proc/<pid>/status; the same for a sleep job under bash -c and under sh (dash)"
  - "man bash (5.3), SIGNALS: 'When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT in addition to these inherited handlers.'"
  - "The recipe run as the next command after the lifecycle readiness check on the first boot of newly created AVDs (three on API 30, one each on API 34 and API 36), and on a second boot of one API 30 AVD"
  - "adb shell pkill --help (toybox) and the exit status of pkill, screenrecord, and adb pull in those runs"
  - "ffprobe and ffmpeg 8.0.1 on the host for the decode check and the frame sheet; external tools that are not part of the Android toolchain"
  - https://developer.android.com/tools/adb (screenrecord writes MPEG-4; Control+C; the three-minute limit; no audio; rotation during recording; adb pull)
  - "cmds/screenrecord/screenrecord.cpp in platform/frameworks/av at the tags android-11.0.0_r1, android-14.0.0_r1, and android-16.0.0_r1 (the --output-format option and its six values, absent from the usage text; FORMAT_MP4 as the default), for example https://android.googlesource.com/platform/frameworks/av/+/refs/tags/android-14.0.0_r1/cmds/screenrecord/screenrecord.cpp"
---

# Video evidence

Reference for **android-emulator-flow-evidence**. A recording suits a flow whose proof is
motion (a transition, a gesture, a loading sequence), not two discrete states. The
recorder is `screenrecord`, a shell utility on the device: it writes an MPEG-4 file to
device storage, and the file comes back with `adb pull`. Its own help is the authority
and differs by system image, so read it on the image you booted:

```bash
$ADB shell screenrecord --help
```

## Start, drive, stop, pull

```bash
$ADB shell screenrecord --verbose /sdcard/flow.mp4 > rec.log 2>&1 &
rec=$!
for i in $(seq 1 50); do grep -q "Content area" rec.log && break; sleep 0.2; done
grep -q "Content area" rec.log || { cat rec.log; exit 1; }   # the recorder never set up

# ... drive the flow (android-emulator-harness, step 4 of its loop) ...

$ADB shell pkill -INT screenrecord   # the interrupt the help text calls Ctrl-C
wait "$rec"                          # adb shell returns once the recorder has exited
mkdir -p sign-in/video
$ADB pull /sdcard/flow.mp4 sign-in/video/flow.mp4
$ADB shell rm /sdcard/flow.mp4
```

- **Start.** `screenrecord` documents no "recording started" signal. With `--verbose` it
  prints three setup lines before any frame count (`Display is ...`,
  `Configuring recorder for ...`, `Content area is ...`); the loop waits for the last of
  them and gives up after ten seconds. A recorder that could not open its file prints
  `Unable to open '<path>': <reason>` and exits 1, which the second line surfaces.
- **Stop.** The help says "Recording continues until Ctrl-C is hit or the time limit is
  reached." With no terminal to press Ctrl-C in, send the same interrupt on the device:
  `pkill -INT screenrecord`. It exits 0 when it signalled a recorder and 1 when none was
  running. It signals every `screenrecord` on the device, and more than one can run at a
  time, so stop only when the recorder is yours.
- **Wait, then pull.** The file on the device is incomplete until the recorder exits.
  `wait "$rec"` returns when it has, with status 0 after an interrupt. A pull made while
  the recorder was still running copied a file the host could not open
  (`moov atom not found`) on each of the three images; on the API 34 image the same
  recording, pulled again after the stop, decoded in full.
- **Write to shared storage.** `/sdcard/` is writable by the shell user. A path the shell
  cannot write (`/data/flow.mp4`) and a directory that does not exist both end the
  recorder at once with exit 1 and the `Unable to open` line.
- **On a first boot, `/sdcard/` may not be ready yet.** Run as the next command after the
  lifecycle readiness check on the first boot of a newly created AVD, the recorder
  printed `Unable to open '/sdcard/flow.mp4': Operation not permitted` and the recipe
  exited 1: on three of three API 30 AVDs and on the one API 34 AVD tried, 17 to 19
  seconds after the device started. It recorded at once on the one API 36 AVD and on a
  second boot of an API 30 AVD, and on every AVD when started again ten seconds later.
  When the reason is `Operation not permitted` on a path under `/sdcard/`, wait and
  start the recorder again.
- **Remove the device copy** after the pull, so the next run cannot pull a stale file.

**The other stop works only with job control.** A SIGINT to the host `adb` client
(`kill -INT "$rec"`) stops the recorder only if the shell that started the job had job
control on. Bash turns it on by default for interactive shells only, and `man bash`
says "When job control is not in effect, asynchronous commands ignore SIGINT and
SIGQUIT". So in a script the client the recipe starts with `&` runs with SIGINT
ignored, which its `SigIgn` mask in `/proc/<pid>/status` showed on each image.

- **In a plain bash script the signal does nothing.** `kill` exits 0, the client was
  still running five seconds later, and it exited 0 only when the recorder reached its
  time limit, in every run on each of the three images; with the default limit that was
  about 177 seconds after the signal. With `--time-limit 0` on the API 34 and API 36
  images there is no limit to reach. `bash -c` text and an `sh` (dash) script start a
  `&` job the same way (seen with a `sleep` job, not with `adb`).
- **After `set -m` in a bash script, run before the recorder starts, it stops the
  recorder.** On each image the client exited 130 within a few milliseconds of the
  signal and the recorder was gone about a quarter of a second after it, leaving a file
  that decoded in full. The client exits first, so there is no exit to wait on and the
  closing `--verbose` lines never arrive: poll `$ADB shell pidof screenrecord` until it
  prints nothing before the pull.
- **`set -m` is not always enough.** A bash script that was itself started with SIGINT
  ignored still started the client with SIGINT ignored after `set -m`, on each image,
  and the signal did nothing; a script that another script starts with `&` is in that
  state (seen with a `sleep` job). In `sh` (dash) with no terminal, `set -m` printed
  `set: can't access tty; job control turned off` and the `sleep` job still ignored the
  signal.

Prefer the on-device interrupt; it does not depend on the shell that runs it.

## Check the pulled file decodes

A successful `adb pull` and a file that opens are not proof the recording plays. Decode
it and count:

```bash
ffprobe -v error -count_frames -select_streams v:0 \
  -show_entries stream=codec_name,width,height,nb_frames,nb_read_frames \
  -of default=nw=1 sign-in/video/flow.mp4
# codec_name=h264
# width=1080
# height=2400
# nb_frames=113
# nb_read_frames=113
```

A sound file prints no error line, and `nb_read_frames` (decoded) equals `nb_frames`
(what the container lists). Then look at it. An agent cannot watch a video, so put
frames on a sheet and read the image:

```bash
ffmpeg -v error -i sign-in/video/flow.mp4 \
  -vf "select='not(mod(n,12))',scale=160:-1,tile=10x1" -frames:v 1 -update 1 sheet.png
```

The sheet is a working file for the check, not part of the bundle. Both tools are
external; if neither is installed, say in the manifest that the recording was not
decoded (`flow-manifest.md`).

This check exists because a recording can come back damaged with no error anywhere in
the capture; see "A recording can come back damaged" below.

## Constraints

- **A time limit that depends on the image.** The default is 180 seconds on all three. On
  the API 30 image the help reads "Default / maximum is 180", and `--time-limit 200` or
  `--time-limit 0` exits 2 with `Time limit 200s outside acceptable range [1,180]`. On
  the API 34 and API 36 images the help reads "Default is 180. Set to 0 to remove the
  time limit", and both values were accepted. The Android documentation still gives 180
  as the maximum. At the limit the recorder stops by itself, finalizes the file, and
  exits 0, so a flow that outlasts it yields a recording that simply ends early; compare
  the flow's length with the limit before you start.
- **No sound.** The Android documentation: "Audio is not recorded with the video file."
  The files pulled here held one video stream and no audio stream.
- **Frames follow the screen, not the clock.** A screen that did not change for five
  seconds produced a file of one or two frames on each image. On the API 34 image, a
  seven-second recording whose only action was opening one screen in its first second
  produced a 3.0-second file of 36 frames. So the file's duration is not the flow's
  duration, and a moment cannot be found in the video from the time it happened.
  Per-step proof is the screenshots (`screenshots.md`); the recording shows the motion
  between them.
- **No rotation mid-recording.** The Android documentation: "Rotation of the screen
  during recording is not supported. If the screen does rotate during recording, some of
  the screen is cut off in the recording."
- **One display, at its own size.** The default is the main display at its native
  resolution and 20 Mbps; `--verbose` printed
  `Configuring recorder for 1080x2400 video/avc at 20.00Mbps` on each image. Size does
  not follow from duration: about six seconds of scrolling came to 9.0 MB on the API 30
  image, 12.2 MB on API 34, and 0.5 MB on API 36. `--size` and `--bit-rate` change both
  (from the help; not run here).
- **MP4 is the default, and what the bundle takes.** The help says it "Records the
  device's display to a .mp4 file", and the files pulled here, all recorded with no
  format option, were H.264 in an MPEG-4 container. The file name does not choose the
  format: one recorded on the API 34 image under the name `flow.webm` was MPEG-4 all
  the same. MP4 is not the only format the recorder can write: its source at the
  Android 11, 14, and 16 release tags parses an `--output-format` option the help does
  not list (`mp4`, `h264`, `webm`, `3gpp`, `frames`, `raw-frames`; read in the source,
  not run here). The bundle's recording is MP4 (`artifact-contract.md`), so leave that
  option off. A GIF or a smaller file is a conversion on the host with a separate tool;
  see **asset-optimization**.
- **`--bugreport` adds a title frame.** On the API 34 image the first frame of a
  `--bugreport` recording was a text card naming the recorder version, the start time,
  the build description, and the OpenGL renderer. The help also promises a timestamp
  overlay: frame 30 of one such recording on that image carried
  `03:01:13.255 f=30 (0)` along its top edge, drawn over the status bar.

## A recording can come back damaged

Of 23 recordings stopped, pulled, and decoded while this file was written, one came back
damaged: the first recording after the first boot of a newly created API 30 AVD. It was
pulled without error and opened as MPEG-4, yet `ffprobe` reported `Invalid NAL unit size`
and decoded 57 of the 66 frames the container listed, and its later frames were smeared
with ghosts of earlier screens. The nine other recordings on that AVD, on the same boot
and two later ones, decoded in full. The cause was not established. The decode check
above is what catches it; a damaged recording is a gap to record, not evidence to
publish.

## The emulator's own recorder

The emulator console has a second recorder (`$ADB emu screenrecord start <file>.webm`)
that writes WebM on the host. It is covered, with its own limits, in
**android-emulator-harness** `references/emulator-ui.md`. This skill's bundle uses
`adb shell screenrecord`, which the Android documentation describes as a shell utility
"for recording the display of devices running Android 4.4 (API level 19) and higher",
so the same recipe is not tied to the emulator.

## See also

- **android-emulator-harness**: driving the flow you are recording (step 4 of its loop),
  and `references/emulator-ui.md` for the console recorder.
- `screenshots.md`: the per-step stills that carry the proof of each state.
- `flow-manifest.md`: recording the video path, or the reason there is none.
- **asset-optimization**: shrinking or converting a recording for where it will be shown.
