// SPDX-License-Identifier: BSD-3-Clause
// The application menu. Items that act on the workspace send a command to the
// window, which runs it exactly as its own keyboard shortcut does
// (src/App.tsx, SHORTCUTS); only fixed project pages open in the browser.
'use strict';

const REPOSITORY = 'https://github.com/mikro-design/airwolf';

/**
 * @param {{ send(command: string): void, openExternal(url: string): void,
 *   version: string, packaged: boolean, platform?: string, name?: string }} options
 */
function menuTemplate({
  send,
  openExternal,
  version,
  packaged,
  platform = process.platform,
  name = 'Airwolf',
}) {
  const mac = platform === 'darwin';
  // The window handles these keys itself. On Windows and Linux the menu only
  // shows them; macOS ignores registerAccelerator, so the window drops a menu
  // command that repeats a key it has just handled (src/App.tsx).
  const command = (label, id, accelerator) => ({
    label,
    id,
    ...(accelerator ? { accelerator, registerAccelerator: false } : {}),
    click: () => send(id),
  });
  // Release builds document the version they are; development builds main.
  const ref = packaged && /^\d+\.\d+\.\d+/.test(version) ? `v${version}` : 'main';
  return [
    ...(mac
      ? [
          {
            label: name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              command('Settings…', 'settings', 'CmdOrCtrl+,'),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        command('Open capture…', 'open-capture', 'CmdOrCtrl+O'),
        command('Export visible packets…', 'export-capture', 'CmdOrCtrl+E'),
        ...(mac ? [] : [{ type: 'separator' }, command('Settings…', 'settings', 'CmdOrCtrl+,')]),
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        command('Live analysis', 'workspace-live', 'CmdOrCtrl+1'),
        command('Discovery', 'workspace-discovery', 'CmdOrCtrl+2'),
        command('IQ Capture', 'workspace-iq', 'CmdOrCtrl+3'),
        { type: 'separator' },
        command('Start or stop receiver', 'toggle-receiver', 'CmdOrCtrl+Enter'),
        { type: 'separator' },
        command('Protocol catalog', 'catalog'),
        command('Data tee', 'data-tee'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(packaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        command('Airwolf help', 'help'),
        {
          label: 'User guide',
          click: () => openExternal(`${REPOSITORY}/blob/${ref}/docs/user-guide.md`),
        },
        { label: 'Release notes', click: () => openExternal(`${REPOSITORY}/releases`) },
        { type: 'separator' },
        { label: 'Report a problem…', click: () => openExternal(`${REPOSITORY}/issues/new`) },
      ],
    },
  ];
}

module.exports = { menuTemplate, REPOSITORY };
