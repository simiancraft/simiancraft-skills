// Calls the functions eas-cli runs before an upload, on the Git repository in the current
// directory: the commit hash and the dirty flag it puts in the build metadata (build/metadata.js),
// and the copy of the project it then archives (build/utils/repository.js calls
// vcsClient.makeShallowCopyAsync). Nothing is uploaded and no account is used.
//   node 00271-2026-12-20-eas-archive-probe.js <eas-cli>/build <destination> [requireCommit]
const path = require('path');
const [build, dest, requireCommit] = process.argv.slice(2);
const { resolveVcsClient } = require(path.join(build, 'vcs'));
(async () => {
  const client = resolveVcsClient(requireCommit === 'requireCommit');
  console.log(`  vcs client: ${client.constructor.name}, requireCommit=${requireCommit === 'requireCommit'}`);
  console.log(`  getCommitHashAsync()          -> ${await client.getCommitHashAsync()}`);
  console.log(`  hasUncommittedChangesAsync()  -> ${await client.hasUncommittedChangesAsync()}`);
  try {
    await client.makeShallowCopyAsync(dest);
    console.log('  makeShallowCopyAsync()        -> returned');
  } catch (e) {
    console.log(`  makeShallowCopyAsync()        -> THREW ${e.message}`);
  }
})();
