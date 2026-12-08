const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dissector', {
  info: () => ipcRenderer.invoke('dissector:info'),
  decode: (request) => ipcRenderer.invoke('dissector:decode', request),
  stop: () => ipcRenderer.invoke('dissector:stop'),
  vendors: (keys) => ipcRenderer.invoke('dissector:vendors', keys),
});
function subscribe(channel, fn) {
  const listener = (_event, data) => fn(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
contextBridge.exposeInMainWorld('radio', {
  info: (request) => ipcRenderer.invoke('radio:info', request),
  start: (config, options) => ipcRenderer.invoke('radio:start', config, options),
  stop: () => ipcRenderer.invoke('radio:stop'),
  onSpectrum: (fn) =>
    subscribe('radio:spectrum', (packet) => {
      try {
        fn(packet.data);
      } finally {
        ipcRenderer.send('radio:spectrum:ack', packet.sequence);
      }
    }),
  onPackets: (fn) =>
    subscribe('radio:packets', (batch) => {
      try {
        fn({ packets: batch.packets, dropped: batch.dropped });
      } finally {
        ipcRenderer.send('radio:packets:ack', batch.sequence);
      }
    }),
  onSweep: (fn) =>
    subscribe('radio:sweep', (packet) => {
      try {
        fn(packet.data);
      } finally {
        ipcRenderer.send('radio:sweep:ack', packet.sequence);
      }
    }),
  onStatus: (fn) => subscribe('radio:status', fn),
});

contextBridge.exposeInMainWorld('iq', {
  list: () => ipcRenderer.invoke('iq:list'),
  take: (id) => ipcRenderer.invoke('iq:take', id),
  frame: (reference) => ipcRenderer.invoke('iq:frame', reference),
  start: (config, seconds) => ipcRenderer.invoke('iq:start', config, seconds),
  stop: () => ipcRenderer.invoke('iq:stop'),
  overview: (id, first, end, columns, slot) =>
    ipcRenderer.invoke('iq:overview', id, first, end, columns, slot),
  decode: (id, first, end, settings, selectedPacket) =>
    ipcRenderer.invoke('iq:decode', id, first, end, settings, selectedPacket),
  cancelDecode: () => ipcRenderer.invoke('iq:cancel-decode'),
  cancelAnalysis: () => ipcRenderer.invoke('iq:cancel-analysis'),
  save: (id, first, end, description) => ipcRenderer.invoke('iq:save', id, first, end, description),
  open: () => ipcRenderer.invoke('iq:open'),
  remove: (id) => ipcRenderer.invoke('iq:remove', id),
  onState: (fn) => subscribe('iq:state', fn),
});

contextBridge.exposeInMainWorld('appMenu', {
  onCommand: (fn) => subscribe('menu:command', fn),
});
contextBridge.exposeInMainWorld('diagnostics', {
  collect: () => ipcRenderer.invoke('diagnostics:collect'),
  report: (build, report) => ipcRenderer.invoke('diagnostics:report', build, report),
});
contextBridge.exposeInMainWorld('updates', {
  check: (automatic) => ipcRenderer.invoke('updates:check', automatic === true),
  open: (url) => ipcRenderer.invoke('updates:open', url),
});
contextBridge.exposeInMainWorld('livePcap', {
  start: () => ipcRenderer.invoke('pcap-live:start'),
  append: (batches) => ipcRenderer.invoke('pcap-live:append', batches),
  stop: () => ipcRenderer.invoke('pcap-live:stop'),
  state: () => ipcRenderer.invoke('pcap-live:state'),
  onState: (fn) => subscribe('pcap-live:state', fn),
});
contextBridge.exposeInMainWorld('zigbeeKeys', {
  list: () => ipcRenderer.invoke('zigbee-keys:list'),
  add: (entry) => ipcRenderer.invoke('zigbee-keys:add', entry),
  remove: (id) => ipcRenderer.invoke('zigbee-keys:remove', id),
  setLevel: (level) => ipcRenderer.invoke('zigbee-keys:level', level),
});
contextBridge.exposeInMainWorld('lorawanKeys', {
  list: () => ipcRenderer.invoke('lorawan-keys:list'),
  add: (entry) => ipcRenderer.invoke('lorawan-keys:add', entry),
  remove: (id) => ipcRenderer.invoke('lorawan-keys:remove', id),
});
contextBridge.exposeInMainWorld('tee', {
  state: () => ipcRenderer.invoke('tee:state'),
  enable: () => ipcRenderer.invoke('tee:enable'),
  disable: () => ipcRenderer.invoke('tee:disable'),
  finding: (report) => ipcRenderer.invoke('tee:finding', report),
  onState: (fn) => subscribe('tee:state', fn),
  allowControl: (allowed) => ipcRenderer.invoke('tee:control-allow', allowed),
  // The window answers each agent control request with {result} or {error}.
  onControl: (fn) => {
    const listener = async (_event, request) => {
      let outcome;
      try {
        outcome = { result: (await fn(request)) ?? null };
      } catch (e) {
        outcome = { error: e instanceof Error ? e.message : String(e) };
      }
      ipcRenderer.send('tee:control-result', request.id, outcome);
    };
    ipcRenderer.on('tee:control', listener);
    return () => ipcRenderer.removeListener('tee:control', listener);
  },
});
