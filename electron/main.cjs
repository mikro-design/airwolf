const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  session,
  safeStorage,
  shell,
} = require('electron');
const { menuTemplate } = require('./app-menu.cjs');
const { createUpdateCheck, isReleasePage } = require('./update-check.cjs');
const { collectDiagnostics, issueUrl } = require('./diagnostics.cjs');
const path = require('node:path');
const { createRadio, validate } = require('./radio.cjs');
const { createIqCapture } = require('./iq-capture.cjs');
let iq;
let zigbeeKeys, lorawanKeys;
const { createZigbeeKeyStore } = require('./zigbee-key-store.cjs');
const { createLoRaWanKeyStore } = require('./lorawan-key-store.cjs');
const { latestEvent } = require('./latest-event.cjs');
const { packetRelay } = require('./packet-relay.cjs');
const { createDissector } = require('./dissector.cjs');
const { crashRecovery } = require('./crash-recovery.cjs');
const { confineFileProtocol } = require('./file-scope.cjs');
const { createLivePcap } = require('./live-pcap.cjs');
const { createControl } = require('./tee-control.cjs');
const { createTee, teeSocketPath } = require('./tee.cjs');
const { withIntegrity } = require('./tee-integrity.cjs');
const fs = require('node:fs');
let tee;
// Until the tee exists (before app ready) there is nothing to tee to.
const teePublish = (...args) => tee?.publish(...args);
const dissector = createDissector();
// A second worker only for Discovery's vendor names: frame decoding cancels
// its own pending request, and must never cancel a lookup (or the reverse).
const vendorTables = createDissector();
let win;
let rendererReady = false;
let closingApp = false;
const send = (channel, data) => {
  if (rendererReady && win && !win.isDestroyed() && !win.webContents.isDestroyed())
    win.webContents.send(channel, data);
};
const livePcap = createLivePcap({
  chooseSave: async (name) => {
    const result = await dialog.showSaveDialog(win, {
      title: 'Capture live packets to PCAP',
      defaultPath: name,
      filters: [
        { name: 'PCAPNG (all link types in one file)', extensions: ['pcapng'] },
        { name: 'PCAP (one file per link type)', extensions: ['pcap'] },
      ],
    });
    return result.canceled ? null : result.filePath;
  },
  emit: (state) => send('pcap-live:state', state),
});
const spectrumRelay = latestEvent((packet) => {
  if (!rendererReady || !win || win.isDestroyed()) return false;
  win.webContents.send('radio:spectrum', packet);
}, receiverStalled);
// Sweep frames are independent 500 ms accumulations; the renderer folds them
// into its own max-hold, so only the latest unsent frame is kept.
const sweepRelay = latestEvent((frame) => {
  if (!rendererReady || !win || win.isDestroyed()) return false;
  win.webContents.send('radio:sweep', frame);
}, receiverStalled);
const packets = packetRelay(
  (batch) => {
    if (!rendererReady || !win || win.isDestroyed()) return false;
    win.webContents.send('radio:packets', batch);
  },
  2000,
  512,
  receiverStalled,
  5000,
  50,
);
const radio = createRadio(
  (data) => {
    teePublish('spectrum', data);
    if (rendererReady) spectrumRelay.offer(data);
  },
  (data) => {
    iq?.onStatus(data);
    teePublish('status', data);
    send('radio:status', data);
  },
  undefined,
  (packet) => {
    iq?.onPacket(packet);
    teePublish('packet', withIntegrity(packet), { source: 'live' });
    if (rendererReady) packets.offer(packet);
  },
  (event) => iq?.onRecording(event),
  (frame) => {
    teePublish('sweep', frame);
    if (rendererReady) sweepRelay.offer(frame);
  },
  (event, config) => iq?.onMaskTrigger(event, config),
);
function resetRelays() {
  spectrumRelay.reset();
  sweepRelay.reset();
  packets.reset();
}
async function stopCapture() {
  iq?.close();
  resetRelays();
  dissector.close();
  await (iq ? iq.stop() : radio.stop());
  resetRelays();
}
function receiverStalled() {
  void stopCapture().then(() =>
    send('radio:status', {
      state: 'error',
      message:
        'Capture stopped: the display did not acknowledge live data. Start the receiver again to resume.',
    }),
  );
}
app.whenReady().then(() => {
  zigbeeKeys = createZigbeeKeyStore({
    file: path.join(app.getPath('userData'), 'zigbee-keys.bin'),
    safeStorage,
  });
  lorawanKeys = createLoRaWanKeyStore({
    file: path.join(app.getPath('userData'), 'lorawan-keys.bin'),
    safeStorage,
  });
  iq = createIqCapture({
    directory: path.join(app.getPath('userData'), 'iq-captures'),
    radio,
    emit: (state) => {
      teePublish('iq', state);
      send('iq:state', state);
    },
    chooseOpen: async () => {
      const result = await dialog.showOpenDialog(win, {
        title: 'Open IQ recording',
        properties: ['openFile'],
        filters: [{ name: 'SigMF metadata', extensions: ['sigmf-meta'] }],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    chooseSave: async (name) => {
      const result = await dialog.showSaveDialog(win, {
        title: 'Save IQ selection',
        defaultPath: name,
        filters: [{ name: 'SigMF metadata', extensions: ['sigmf-meta'] }],
      });
      return result.canceled ? null : result.filePath;
    },
  });
  const updateCheck = createUpdateCheck({
    fetch: (url, init) => net.fetch(url, init),
    version: app.getVersion(),
    ...(process.env.AIRWOLF_UPDATE_URL ? { url: process.env.AIRWOLF_UPDATE_URL } : {}),
  });
  const teeSettings = path.join(app.getPath('userData'), 'tee-settings.json');
  const teeExports = path.join(app.getPath('userData'), 'tee-exports');
  // Opt-in radio control: requests go to the window, which applies them.
  const control = createControl({
    send: (message) => send('tee:control', message),
    ready: () => rendererReady && !!win && !win.isDestroyed(),
  });
  const teeState = (state = tee.state()) => ({ ...state, control: control.allowed });
  tee = createTee({
    socketPath: teeSocketPath(app.getPath('userData')),
    emit: (state) => send('tee:state', teeState(state)),
    info: () => ({ app: 'Airwolf', version: app.getVersion(), exports: teeExports }),
    // How an MCP client starts the Airwolf MCP server with this app's runtime.
    details: {
      mcp: {
        command: process.execPath,
        args: [path.join(app.getAppPath(), 'electron', 'mcp.cjs')],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    },
    requests: {
      iq_takes: async () => (await iq.list()).captures,
      iq_export: ({ take, first, end }) => {
        if (typeof take !== 'string' || !Number.isSafeInteger(first) || !Number.isSafeInteger(end))
          throw new Error('iq_export takes a take id and integer first and end samples');
        return iq.exportTo(take, first, end, 'Exported through the Airwolf data tee', teeExports);
      },
      control: (message) => control.request(message),
    },
  });
  // The tee is off until turned on, and then stays on across restarts.
  const rememberTee = (enabled) =>
    fs.promises
      .writeFile(teeSettings, JSON.stringify({ enabled, control: control.allowed }))
      .catch(() => {});
  try {
    const saved = JSON.parse(fs.readFileSync(teeSettings, 'utf8'));
    control.setAllowed(saved.control === true);
    if (saved.enabled === true) void tee.enable();
  } catch {
    /* Not turned on yet. */
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      // Plain objects; tests/desktop/menu.mjs checks the built menu.
      /** @type {Electron.MenuItemConstructorOptions[]} */ (
        menuTemplate({
          send: (command) => send('menu:command', command),
          openExternal: (url) => void shell.openExternal(url),
          version: app.getVersion(),
          packaged: app.isPackaged,
        })
      ),
    ),
  );
  confineFileProtocol(protocol, net, path.join(__dirname, '../dist'));
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  );
  ipcMain.on('tee:control-result', (event, id, outcome) => {
    if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      control.settle(id, outcome);
  });
  ipcMain.on('radio:packets:ack', (event, sequence) => {
    if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      packets.acknowledge(sequence);
  });
  ipcMain.on('radio:sweep:ack', (event, sequence) => {
    if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      sweepRelay.acknowledge(sequence);
  });
  ipcMain.on('radio:spectrum:ack', (event, sequence) => {
    if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      spectrumRelay.acknowledge(sequence);
  });
  for (const [channel, fn] of /** @type {[string, (...args: any[]) => any][]} */ ([
    ['pcap-live:start', () => livePcap.start()],
    ['pcap-live:append', (batches) => livePcap.append(batches)],
    ['pcap-live:stop', () => livePcap.stop()],
    ['pcap-live:state', () => livePcap.state()],
    ['radio:info', (request) => radio.info(request)],
    [
      'radio:start',
      async (config, options) => {
        if (!rendererReady)
          throw new Error('The display is loading; wait before starting capture.');
        if (iq.isRecording()) throw new Error('Stop the IQ take before changing the receiver');
        validate(config);
        await radio.stop();
        resetRelays();
        if (!rendererReady)
          throw new Error('The display is loading; wait before starting capture.');
        // An IQ take may have been requested while the previous receiver stopped.
        if (iq.isRecording()) throw new Error('Stop the IQ take before changing the receiver');
        if (config.mask) radio.setMaskDirectory(await iq.prepareMask());
        // A reception the person started resumes after its USB device is
        // unplugged and plugged back in; surveys and IQ takes do not.
        return radio.start(config, undefined, { reconnect: options?.reconnect === true });
      },
    ],
    [
      'radio:stop',
      async () => {
        await (iq.isRecording() ? iq.stop() : radio.pause());
        // A frame still in flight when the renderer stopped listening is never
        // acknowledged; with the receiver stopped, nothing is owed.
        resetRelays();
      },
    ],
    ['iq:list', () => iq.list()],
    ['iq:take', (id) => iq.take(id)],
    ['iq:frame', (reference) => iq.frame(reference)],
    [
      'iq:start',
      (config, seconds) => {
        if (!rendererReady) throw new Error('The display is loading');
        return iq.start(config, seconds);
      },
    ],
    ['iq:stop', () => iq.stop()],
    ['iq:overview', (...args) => iq.overview(...args)],
    [
      'iq:decode',
      async (id, ...args) => {
        const result = await iq.decode(id, ...args);
        for (const packet of result.packets ?? [])
          teePublish('packet', withIntegrity(packet), { source: 'replay', take: id });
        return result;
      },
    ],
    ['iq:cancel-decode', () => iq.cancelDecode()],
    ['iq:cancel-analysis', () => iq.cancelAnalysis()],
    ['iq:save', (...args) => iq.save(...args)],
    ['iq:open', () => iq.open()],
    ['iq:remove', (id) => iq.remove(id)],
    ['dissector:info', () => dissector.info()],
    ['dissector:vendors', (keys) => vendorTables.vendors(keys)],
    [
      'dissector:decode',
      (request) =>
        dissector.dissect(request, { ...zigbeeKeys.secrets(), lorawan: lorawanKeys.secrets() }),
    ],
    ['zigbee-keys:list', () => zigbeeKeys.list()],
    [
      'zigbee-keys:add',
      (entry) => {
        dissector.stop();
        return zigbeeKeys.add(entry);
      },
    ],
    [
      'zigbee-keys:remove',
      (id) => {
        dissector.stop();
        return zigbeeKeys.remove(id);
      },
    ],
    [
      'zigbee-keys:level',
      (level) => {
        dissector.stop();
        return zigbeeKeys.setLevel(level);
      },
    ],
    ['lorawan-keys:list', () => lorawanKeys.list()],
    [
      'lorawan-keys:add',
      (entry) => {
        dissector.stop();
        return lorawanKeys.add(entry);
      },
    ],
    [
      'lorawan-keys:remove',
      (id) => {
        dissector.stop();
        return lorawanKeys.remove(id);
      },
    ],
    ['dissector:stop', () => dissector.stop()],
    [
      // automatic: the launch check, which development builds and test runs
      // skip unless AIRWOLF_UPDATE_URL points them at a stand-in server.
      'updates:check',
      (automatic) =>
        automatic === true &&
        (process.env.AIRWOLF_UPDATE_CHECK === '0' ||
          (!app.isPackaged && !process.env.AIRWOLF_UPDATE_URL))
          ? null
          : updateCheck(),
    ],
    [
      'diagnostics:collect',
      () => collectDiagnostics({ version: app.getVersion(), packaged: app.isPackaged }),
    ],
    [
      'diagnostics:report',
      (build, report) => {
        if (typeof build !== 'string' || typeof report !== 'string')
          throw new Error('A report is text');
        return shell.openExternal(issueUrl(build, report));
      },
    ],
    [
      'updates:open',
      (url) => {
        if (!isReleasePage(url)) throw new Error('Not an Airwolf release page');
        return shell.openExternal(url);
      },
    ],
    ['tee:state', () => teeState()],
    [
      'tee:enable',
      async () => {
        const state = await tee.enable();
        if (state.enabled) await rememberTee(true);
        return teeState(state);
      },
    ],
    [
      'tee:disable',
      async () => {
        await rememberTee(false);
        return teeState(await tee.disable());
      },
    ],
    [
      'tee:control-allow',
      async (allowed) => {
        if (typeof allowed !== 'boolean') throw new Error('Radio control is on or off');
        control.setAllowed(allowed);
        await rememberTee(tee.state().enabled);
        const state = teeState();
        send('tee:state', state);
        return state;
      },
    ],
    [
      // Findings computed by the display (Discovery), as their report object.
      'tee:finding',
      (report) => {
        if (!report || typeof report !== 'object' || Array.isArray(report))
          throw new Error('A finding is a report object');
        if (JSON.stringify(report).length > 4 << 20) throw new Error('Finding is too large');
        tee.publish('finding', report);
      },
    ],
  ])) {
    ipcMain.handle(channel, (event, ...args) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame
      )
        throw new Error('Untrusted sender');
      return fn(...args);
    });
  }
  function createWindow() {
    win = new BrowserWindow({
      show: process.env.AIRWOLF_TEST_HEADLESS !== '1',
      width: 1560,
      height: 1040,
      minWidth: 1000,
      minHeight: 700,
      backgroundColor: '#101317',
      title: 'Airwolf',
      icon: path.join(__dirname, '../dist/airwolf-mark.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const window = win;
    const recovery = crashRecovery();
    let closingWindow = false;
    window.on('close', () => {
      closingWindow = true;
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    // A cancelled navigation leaves the existing document and its subscriptions
    // intact. Only a committed main-frame navigation replaces the renderer page.
    window.webContents.on('did-navigate', () => {
      rendererReady = false;
      void stopCapture();
    });
    // A failed load leaves Chromium's error page in a blank window (seen on
    // Debian/Xvfb next to a GPU process failure). Retry a few times and log
    // why, so a window that stays blank says what happened.
    let failedLoads = 0;
    const loadWorkspace = () =>
      window.loadFile(path.join(__dirname, '../dist/index.html')).catch(() => {});
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: replaced or cancelled, not failed
      console.error(`Airwolf: the window could not load ${url}: ${description} (${code})`);
      if (++failedLoads > 3) return;
      setTimeout(() => {
        if (!closingApp && !closingWindow && win === window && !window.isDestroyed())
          void loadWorkspace();
      }, 500 * failedLoads);
    });
    window.webContents.on('did-finish-load', () => {
      rendererReady = true;
      failedLoads = 0;
    });
    window.webContents.on('render-process-gone', () => {
      rendererReady = false;
      // Release USB ownership before rebuilding the display. Recovery leaves
      // capture stopped; a fresh renderer can start the receiver normally.
      void stopCapture().then(async () => {
        if (closingApp || closingWindow || win !== window || window.isDestroyed()) return;
        if (!recovery.allow()) {
          const { response } = await dialog.showMessageBox(window, {
            type: 'error',
            title: 'Airwolf could not recover the display',
            message: 'The display has crashed repeatedly. The receiver is stopped.',
            detail:
              'Automatic recovery has stopped. Close Airwolf or try loading the display again.',
            buttons: ['Close Airwolf', 'Try again'],
            defaultId: 0,
            cancelId: 0,
          });
          if (response === 0) {
            app.quit();
            return;
          }
          recovery.reset();
        }
        if (!closingApp && !closingWindow && win === window && !window.isDestroyed())
          await loadWorkspace();
      });
    });
    window.on('closed', () => {
      rendererReady = false;
      void stopCapture();
      win = null;
    });
    void loadWorkspace();
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  // macOS apps stay open without windows, unless the windows closed because
  // the app is quitting: a SIGTERM quit deferred by before-quit below reaches
  // here instead of will-quit, and would otherwise leave Airwolf running.
  if (process.platform !== 'darwin' || closingApp) app.quit();
});
let quitting = false;
app.on('will-quit', () => {
  zigbeeKeys?.clearSession();
  lorawanKeys?.clearSession();
});
app.on('before-quit', (event) => {
  closingApp = true;
  if (quitting) return;
  event.preventDefault();
  livePcap.stop();
  void tee?.disable();
  dissector.close();
  vendorTables.close();
  iq?.close();
  Promise.allSettled([iq?.abortExports(), iq ? iq.stop() : radio.stop()]).finally(() => {
    quitting = true;
    app.quit();
  });
});
