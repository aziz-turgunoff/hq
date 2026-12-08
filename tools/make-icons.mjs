#!/usr/bin/env node
// Generates the HQ360 app icons from the single mark definition in web/src/ui/mark.ts.
// Usage: node tools/make-icons.mjs [--preview <dir>]
//   icon-192.png, icon-512.png   purpose "any": rounded dark tile, petals with even padding
//   maskable-512.png             purpose "maskable": full bleed, glyph inside the central 80 % circle
//   apple-touch-icon.png (180)   full bleed, opaque (iOS rounds the corners itself)
//   favicon.svg                  vector tile for browser tabs
// --preview writes maskable-circle.png (the maskable icon under a circle mask) and a contact
// sheet, for checking by eye; they are not part of the app.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { markSvg, MARK_TILE } from '../web/src/ui/mark.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'web/public/icons');
await mkdir(out, { recursive: true });

const ANY = 0.56; // glyph width / tile: even ~22 % padding on every side
const MASKABLE = 0.5; // square glyph: half-diagonal ~0.35 of the size (< 0.40 safe radius)

async function png(file, size, glyph, shape, opaque = false) {
  let img = sharp(Buffer.from(markSvg({ size, glyph, shape })), { density: 72 });
  if (opaque) img = img.flatten({ background: MARK_TILE });
  await img.png({ compressionLevel: 9 }).toFile(join(out, file));
  console.log(`${file} ${size}x${size}`);
}

await png('icon-192.png', 192, ANY, 'rounded');
await png('icon-512.png', 512, ANY, 'rounded');
await png('maskable-512.png', 512, MASKABLE, 'square');
await png('apple-touch-icon.png', 180, ANY, 'square', true);
await writeFile(join(out, 'favicon.svg'), markSvg({ size: 64, glyph: 0.6, shape: 'rounded' }) + '\n');
console.log('favicon.svg');

const previewAt = process.argv.indexOf('--preview');
if (previewAt > 0 && process.argv[previewAt + 1]) {
  const dir = resolve(process.argv[previewAt + 1]);
  await mkdir(dir, { recursive: true });
  const size = 512;
  const circle = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="256" cy="256" r="256"/></svg>`,
  );
  const safe = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="256" cy="256" r="204.8" fill="none" stroke="#e0245e" stroke-width="2" stroke-dasharray="6 6"/></svg>`,
  );
  const masked = await sharp(join(out, 'maskable-512.png')).composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: '#ffffff' } })
    .composite([{ input: masked }, { input: safe }])
    .png()
    .toFile(join(dir, 'maskable-circle.png'));
  // Contact sheet: any-512, maskable under circle, apple-touch with an iOS-like corner, favicon at 32
  const W = 4 * 260 + 20;
  const tiles = [
    await sharp(join(out, 'icon-512.png')).resize(240).toBuffer(),
    await sharp(masked).resize(240).toBuffer(),
    await sharp(join(out, 'apple-touch-icon.png'))
      .resize(240)
      .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><rect width="240" height="240" rx="54"/></svg>'), blend: 'dest-in' }])
      .png()
      .toBuffer(),
    await sharp(Buffer.from(markSvg({ size: 32, glyph: 0.6, shape: 'rounded' }))).png().toBuffer(),
  ];
  await sharp({ create: { width: W, height: 280, channels: 4, background: '#e9e9ee' } })
    .composite(tiles.map((input, i) => ({ input, left: 20 + i * 260 + (i === 3 ? 104 : 0), top: i === 3 ? 124 : 20 })))
    .png()
    .toFile(join(dir, 'icons-sheet.png'));
  console.log(`previews in ${dir}`);
}
