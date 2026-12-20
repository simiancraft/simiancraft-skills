// Call the functions that `eas build:run` runs once it has an APK on disk, from an installed
// eas-cli, without the account and project the command itself requires.
//
//   node 00271-2026-12-20-eas-run-probe.js <dir>/node_modules/eas-cli/build [<serial> <apk>]
//
// With one argument it only reads: which emulators eas-cli sees and which one it would use.
// With a serial and an APK it also calls eas-cli's own install and start functions on that one
// emulator, the two calls build:run makes after choosing (run/android/run.js).
const [build, serial, apk] = process.argv.slice(2);
const adb = require(`${build}/run/android/adb`);
const emulator = require(`${build}/run/android/emulator`);
const aapt = require(`${build}/run/android/aapt`);

(async () => {
  const running = await adb.getRunningEmulatorsAsync();
  console.log('getRunningEmulatorsAsync():      ', JSON.stringify(running));
  console.log('getFirstRunningEmulatorAsync():  ', JSON.stringify(await adb.getFirstRunningEmulatorAsync()));
  if (!serial) return;
  const target = running.find(e => e.pid === serial);
  if (!target) throw new Error(`${serial} is not among the running emulators`);
  console.log(`installAppAsync(${JSON.stringify(target)}, <apk>)`);
  await emulator.installAppAsync(target, apk);
  const { packageName, activityName } = await aapt.getAptParametersAsync(apk);
  console.log(`getAptParametersAsync(<apk>):     ${JSON.stringify({ packageName, activityName })}`);
  await emulator.startAppAsync(target, packageName, activityName);
})().catch(error => {
  console.error('FAILED:', error.message);
  process.exit(1);
});
