// Writes the catalog icons, src/appmeta/icon_front_8x8.png and icon_back_11x11.png: four status squares. The front
// one is 8-bit RGBA in the status colours (blocked amber, working blue, done green, idle grey); the back display is
// greyscale, and the firmware wants its icon in one grey (#888888), so that one is 8-bit grey + alpha. No dependencies.
//
//   node tools/make-icons.mjs

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const COLORS = { A: [0xff, 0xb0, 0x00], B: [0x5a, 0xa9, 0xff], G: [0x5f, 0xd0, 0x68], I: [0x8a, 0x8e, 0x9c], W: [0x88, 0x88, 0x88] };

const FRONT = [
  "........",
  ".AA..BB.",
  ".AA..BB.",
  "........",
  "........",
  ".GG..II.",
  ".GG..II.",
  "........",
];

const BACK = [
  "...........",
  ".WWW...WWW.",
  ".WWW...WWW.",
  ".WWW...WWW.",
  "...........",
  "...........",
  "...........",
  ".WWW...WWW.",
  ".WWW...WWW.",
  ".WWW...WWW.",
  "...........",
];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** `grey`: 8-bit grey + alpha (PNG colour type 4), each pixel's luma; else 8-bit RGBA (colour type 6). */
function png(rows, { grey = false } = {}) {
  const w = rows[0].length;
  const h = rows.length;
  const bpp = grey ? 2 : 4;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = grey ? 4 : 6;
  const raw = Buffer.alloc(h * (1 + w * bpp));
  rows.forEach((row, y) => {
    const o = y * (1 + w * bpp);
    raw[o] = 0; // no filter
    [...row].forEach((ch, x) => {
      const rgb = COLORS[ch];
      const p = o + 1 + x * bpp;
      if (!rgb) return;
      const px = grey ? [Math.round(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2])] : rgb;
      px.forEach((v, c) => (raw[p + c] = v));
      raw[p + bpp - 1] = 0xff;
    });
  });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const dir = new URL("../src/appmeta/", import.meta.url);
writeFileSync(new URL("icon_front_8x8.png", dir), png(FRONT));
writeFileSync(new URL("icon_back_11x11.png", dir), png(BACK, { grey: true }));
console.log("wrote src/appmeta/icon_front_8x8.png and icon_back_11x11.png");
