// IQ library files: working-folder ownership, crash leftovers, safe publishing
// of exports and bounded reading of SigMF metadata.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { constants: fsConstants } = require('node:fs');
// Working folders (a take being recorded, an export being assembled) carry
// their owner. After a crash they are removed once that owner has exited.
// Without a live local owner (older versions, another host on a shared home)
// a folder is removed only when it is a day old: no take or export lasts that
// long (134217728 samples is under 7 s at 20 MS/s).
const OWNER = 'owner.json';
const claim = (dir) =>
  fs.writeFile(
    path.join(dir, OWNER),
    JSON.stringify({ pid: process.pid, host: os.hostname(), started: Date.now() }),
  );
async function abandoned(dir, now = Date.now()) {
  let owner = null;
  try {
    owner = JSON.parse(await fs.readFile(path.join(dir, OWNER), 'utf8'));
  } catch {
    /* no owner record */
  }
  if (owner?.host === os.hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
    if (owner.pid === process.pid) return false;
    try {
      process.kill(owner.pid, 0);
      return false;
    } catch (error) {
      if (error.code === 'ESRCH') return true;
      return false; // EPERM: alive, another user's
    }
  }
  return now - (await fs.lstat(dir)).mtimeMs > 24 * 3600 * 1000;
}
// Publish without replacing an existing file. Hard links are atomic, but FAT,
// exFAT and some network or synced folders do not support them.
async function publishNew(from, to) {
  try {
    await fs.link(from, to);
  } catch (error) {
    if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP', 'EXDEV', 'EINVAL'].includes(error.code))
      throw error;
    try {
      await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL);
    } catch (copyError) {
      if (copyError.code !== 'EEXIST') await fs.rm(to, { force: true });
      throw copyError;
    }
  }
}
// An export interrupted by a crash leaves its hidden working folder beside
// the user's files. Only folders of exactly that shape are touched.
async function sweepExportFolders(parent) {
  let names = [];
  try {
    names = await fs.readdir(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^\.airwolf-iq-[A-Za-z0-9]{6}$/.test(name)) continue;
    const dir = path.join(parent, name);
    try {
      if (!(await fs.lstat(dir)).isDirectory()) continue;
      const entries = await fs.readdir(dir);
      if (!entries.every((n) => ['samples.iq', 'metadata.json', OWNER].includes(n))) continue;
      if (await abandoned(dir)) await fs.rm(dir, { recursive: true, force: true });
    } catch {
      /* left alone */
    }
  }
}
module.exports = { OWNER, claim, abandoned, publishNew, sweepExportFolders };
