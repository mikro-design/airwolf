// Where a bundled native program is: an environment override, else the
// packaged app's resources, else a source checkout's build. When none exists
// the build path is returned, so starting it fails with ENOENT, which each
// caller turns into its own "not included in this build" message.
'use strict';
const { existsSync } = require('node:fs');
const path = require('node:path');

function nativeBinary(name, override) {
  if (override) return override;
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'native', file),
    path.join(__dirname, '..', 'native', 'build', 'bin', file),
  ].filter(Boolean);
  return candidates.find(existsSync) ?? candidates.at(-1);
}

module.exports = { nativeBinary };
