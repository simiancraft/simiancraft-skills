---
title: Prerequisites
summary: resolve the Android SDK binaries, a JDK, and Maestro into shell variables, then verify the host can boot and drive an emulator before anything else
status: complete
sources:
  - "emulator -accel-check and emulator -help-accel (ship with the SDK emulator package; the KVM check and what acceleration requires)"
  - "ls -l /dev/kvm and id -nG (the device's owning group and the caller's groups)"
  - "newgrp(1) (the sg page), gpasswd(1), sudo(8), and sudoers(5) man pages (running under a group, adding a member, sudo -g, env_reset)"
  - "dpkg -S \"$(command -v sg)\" (the package that ships sg on this host)"
  - https://packages.ubuntu.com/jammy/amd64/login/filelist (sg and newgrp in the login package on Ubuntu 22.04)
  - "The avdmanager and maestro launcher scripts (how each resolves java) and maestro --version"
  - https://developer.android.com/studio/run/emulator-acceleration
  - "ls \"$HOME/Android/Sdk\" (the SDK root on the Linux host this file was verified on; emulator, adb, sdkmanager, and avdmanager resolved under it with ANDROID_HOME unset)"
  - https://developer.android.com/tools/variables (ANDROID_HOME, ANDROID_AVD_HOME; its export example uses ~/Library/Android/sdk)
  - https://developer.android.com/tools/sdkmanager (the cmdline-tools/latest layout)
  - https://docs.maestro.dev/maestro-cli/how-to-install-maestro-cli
---

# Prerequisites

Reference for **android-emulator-harness**. Verify these once per machine, and run the
variable block in every new shell: the rest of the skill and `lifecycle.md` use `$SDK`,
`$EMU`, `$ADB`, `$SDKMGR`, `$AVDMGR`, and `$MAESTRO` from it.

## Resolve the binaries

Resolve every binary explicitly; do not trust a stale PATH `emulator` or the system `java`.

```bash
# ANDROID_HOME is the SDK root (it holds platform-tools/ and emulator/).
# Examples: $HOME/Android/Sdk (the Linux host this was verified on; the fallback below),
#   ~/Library/Android/sdk (macOS; the example in Android's variables documentation).
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
# JDK home is OS/distro-specific; point this at wherever your JDK 17 lives.
#   Debian/Ubuntu: /usr/lib/jvm/java-17-openjdk-amd64   macOS: $(/usr/libexec/java_home -v 17)
export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
export PATH="$JAVA_HOME/bin:$PATH"          # so a bare `java` is the same JDK the launchers pick
SDK="$ANDROID_HOME"; EMU="$SDK/emulator/emulator"; ADB="$SDK/platform-tools/adb"
# modern SDKs install to cmdline-tools/latest/bin; older/hand-installed to cmdline-tools/tools/bin
CLT="$(ls -d "$SDK"/cmdline-tools/latest/bin 2>/dev/null || ls -d "$SDK"/cmdline-tools/*/bin 2>/dev/null | head -1)"
SDKMGR="$CLT/sdkmanager"; AVDMGR="$CLT/avdmanager"
MAESTRO="$HOME/.maestro/bin/maestro"
```

## The checks

Each is one command with a clear pass signal. Run them after the block above.

```bash
java -version 2>&1 | head -1    # 17 or newer
"$ADB" version | head -1        # Android Debug Bridge version ...
"$EMU" -accel-check             # KVM (version N) is installed and usable.
"$MAESTRO" --version            # 2.x
"$ADB" devices                  # is an emulator already up?
```

- **The Android SDK.** `$EMU`, `$ADB`, `$SDKMGR`, and `$AVDMGR` must each exist. The
  command-line tools live under `cmdline-tools/latest/bin` in a current SDK; the block
  falls back to whatever `cmdline-tools/*/bin` is present.
- **A JDK 17 or newer that every launcher resolves.** The `avdmanager` and Maestro
  launcher scripts both run `$JAVA_HOME/bin/java` when `JAVA_HOME` is set, and the `java`
  on PATH only when it is not (read the "Determine the Java command" part of each script).
  Maestro 2.x then exits with `ERROR: Java 17 or higher is required` if that Java is
  older, so a stale `JAVA_HOME` pointing at an old JDK overrides a good PATH `java`. The
  block sets both, so the launchers and a bare `java -version` agree.
- **Maestro, the driver.** `"$MAESTRO" --version` prints a 2.x version. If the binary is
  missing, install it: `curl -fsSL "https://get.maestro.mobile.dev" | bash` (it lands in
  `~/.maestro/bin`).
- **EAS, only when the APK comes from an EAS build.** If `eas` isn't on PATH, install
  `eas-cli` and use it directly, or use the Expo MCP `mcp__expo-mcp__*` tools if your host
  provides them.

## KVM access

x86 and x86_64 images need hardware acceleration, which on Linux is KVM
(`"$EMU" -help-accel`). `"$EMU" -accel-check` is the check; it prints
`KVM (version N) is installed and usable.` when the emulator can use it.

- **KVM group.** `/dev/kvm` is group `kvm` (`ls -l /dev/kvm`), so the user must be in that
  group (`id -nG`). Add it with `sudo gpasswd -a $USER kvm` (needs a real terminal for the
  password). A new login picks the group up; without one, launch under `sg kvm -c "..."`,
  which runs the command with that group. Symptom if the emulator cannot use KVM: it
  refuses to start with `x86_64 emulation currently requires hardware acceleration!`.
- **`sg` may not be installed.** Ubuntu 22.04 ships `sg` and `newgrp` in the `login`
  package; on Ubuntu 26.04 `dpkg -S "$(command -v sg)"` names `util-linux-extra`, whose
  priority is `optional` (`apt-cache show util-linux-extra`), so a host can lack it. The
  boot line then fails with `sg: command not found` and no emulator starts. Check
  `command -v sg` first. If it is absent, pick one:
  - drop the wrapper when `id -nG` already lists `kvm` (any login after the group was added);
  - install `util-linux-extra`;
  - replace `sg kvm -c "<cmd>"` with `sudo -u "$USER" -g kvm <cmd>`, passing `ANDROID_HOME`
    and `ANDROID_AVD_HOME` through `env`, since sudo resets the environment.

If a check fails, stop and fix it before creating or booting an AVD; a missing tool
surfaces later as a confusing "command not found" or an emulator that never appears in
`adb devices`.
