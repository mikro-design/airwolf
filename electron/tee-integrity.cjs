// The checksum verdict for a teed packet, the same check Discovery applies
// (src/lib/forensics.ts surveyIntegrity): the receiver's own when it gives
// one, else the FCS/CRC where the frame alone allows it, else 'unchecked'.
const CRC32 = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC32[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
// IEEE 802.15.4 FCS (CRC-16/KERMIT).
function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0x8408 : 0);
  }
  return crc;
}
function bleCrc(bytes, crc) {
  for (const byte of bytes)
    for (let bit = 0; bit < 8; bit++) {
      const feedback = ((crc >>> 23) ^ (byte >>> bit)) & 1;
      crc = (crc << 1) & 0xffffff;
      if (feedback) crc ^= 0x65b;
    }
  const reverse = (n) => {
    let v = 0;
    for (let i = 0; i < 8; i++) v = (v << 1) | ((n >>> i) & 1);
    return v;
  };
  return [reverse(crc >>> 16), reverse(crc >>> 8), reverse(crc)];
}
const le32 = (b) => (b.at(-4) | (b.at(-3) << 8) | (b.at(-2) << 16) | (b.at(-1) << 24)) >>> 0;

function packetIntegrity(packet) {
  if (packet.integrity) return packet.integrity;
  const b = packet.bytes ?? [];
  const p = packet.protocol;
  if ((p === 'wifi' || (p === 'uwb' && packet.uwb?.fcsBits === 32)) && b.length >= 4)
    return le32(b) === crc32(b.slice(0, -4)) ? 'valid' : 'invalid';
  if ((p === 'zigbee' || p === '15p4' || p === 'uwb') && b.length >= 2)
    return crc16(b.slice(0, -2)) === (b.at(-2) | (b.at(-1) << 8)) ? 'valid' : 'invalid';
  if (p === 'ble' && b.length >= 9) {
    if (packet.channel < 37 && packet.crcInit === undefined) return 'unchecked';
    const crc = bleCrc(b.slice(4, -3), packet.crcInit ?? 0x555555);
    return crc.every((v, i) => v === b[b.length - 3 + i]) ? 'valid' : 'invalid';
  }
  return 'unchecked';
}
const withIntegrity = (packet) =>
  packet.integrity ? packet : { ...packet, integrity: packetIntegrity(packet) };

module.exports = { packetIntegrity, withIntegrity };
