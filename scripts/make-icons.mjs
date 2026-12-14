// Generates the PWA icons as PNGs with no dependencies (Node zlib + a
// hand-rolled PNG encoder). Run once: `npm run icons`. Output: public/icons/.
//
// Design: dark background, a blue camera-lens ring, a red "recording" dot.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const BG = [11, 13, 16];
const PANEL = [22, 26, 32];
const BLUE = [63, 167, 255];
const RED = [255, 59, 59];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * @param size  pixel size
 * @param maskable  full-bleed background, artwork kept inside the 80% safe zone
 */
function draw(size, maskable) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 4; // supersampling for smooth edges
  const c = size / 2;
  const scale = maskable ? 0.72 : 1; // artwork scale
  const corner = size * 0.22;

  const sample = (x, y) => {
    // background: rounded square (or full bleed when maskable)
    if (!maskable) {
      const dx = Math.max(Math.abs(x - c) - (c - corner), 0);
      const dy = Math.max(Math.abs(y - c) - (c - corner), 0);
      if (dx * dx + dy * dy > corner * corner) return null;
    }
    const r = Math.hypot(x - c, y - c) / (size / 2) / scale;
    const recDot = Math.hypot(x - (c + size * 0.27 * scale), y - (c - size * 0.27 * scale)) / (size / 2) / scale;
    if (recDot < 0.11) return RED;
    if (r > 0.5 && r < 0.66) return BLUE;
    if (r <= 0.5 && r > 0.22) return PANEL;
    if (r <= 0.22) return BLUE.map((v) => Math.round(v * 0.45));
    return BG;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let R = 0, G = 0, B = 0, A = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const col = sample(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss);
          if (!col) continue;
          R += col[0]; G += col[1]; B += col[2]; A += 255;
        }
      }
      const n = ss * ss;
      const covered = A / 255;
      const i = (y * size + x) * 4;
      px[i] = covered ? Math.round(R / covered) : 0;
      px[i + 1] = covered ? Math.round(G / covered) : 0;
      px[i + 2] = covered ? Math.round(B / covered) : 0;
      px[i + 3] = Math.round(A / n);
    }
  }
  return encodePng(size, px);
}

const icons = [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true],
];
for (const [name, size, maskable] of icons) {
  writeFileSync(join(outDir, name), draw(size, maskable));
  console.log(`wrote public/icons/${name}`);
}
