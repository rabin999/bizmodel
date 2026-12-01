/**
 * Exports the Bizmodel mark (docs/design/branding/bizmodel-mark.svg) to every icon the product
 * ships: the web favicon, PNG sizes, the maskable PWA icon, the About icon, and the desktop
 * icon.png / icon.ico / icon.icns. Renders with Chromium through playwright-core and writes the
 * ICO and ICNS containers by hand (PNG entries), so it runs on Linux, macOS and Windows.
 *
 *   PLAYWRIGHT_MODULE=<path to playwright-core> CHROME_PATH=<chromium> node tools/generate-icons.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const brand = join(root, 'docs/design/branding');
const web = join(brand, 'web');
const desktop = join(root, 'apps/desktop/resources/icons');
const svg = readFileSync(join(brand, 'bizmodel-mark.svg'), 'utf8');
mkdirSync(web, { recursive: true });
mkdirSync(desktop, { recursive: true });

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const png = {};
try {
  const page = await browser.newPage();
  /** `inset`: fraction of the side left empty around the mark (maskable safe zone, desktop margin). */
  async function render(size, { inset = 0, fill = null } = {}) {
    const data = await page.evaluate(async ({ svg, size, inset, fill }) => {
      const img = new Image();
      img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (fill !== null) { ctx.fillStyle = fill; ctx.fillRect(0, 0, size, size); }
      const side = size * (1 - 2 * inset);
      ctx.drawImage(img, (size - side) / 2, (size - side) / 2, side, side);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { svg, size, inset, fill });
    return Buffer.from(data, 'base64');
  }
  for (const size of [16, 32, 48, 180, 192, 512]) writeFileSync(join(web, `icon-${size}.png`), (png[size] = await render(size)));
  // Maskable: the platform keeps only the centred 80% circle, so the mark sits inside it on its own blue.
  writeFileSync(join(web, 'icon-maskable-512.png'), await render(512, { inset: 0.12, fill: '#1E3A8A' }));
  writeFileSync(join(web, 'app-icon.png'), await render(256));
  writeFileSync(join(web, 'mark.svg'), svg);
  // Desktop: 1024 px master with a 5% transparent margin, as native app tiles expect.
  png.desktop = await render(1024, { inset: 0.05 });
  writeFileSync(join(desktop, 'icon.png'), png.desktop);
  png.d16 = await render(16, { inset: 0.05 });
  png.d32 = await render(32, { inset: 0.05 });
  png.d48 = await render(48, { inset: 0.05 });
  png.d256 = await render(256, { inset: 0.05 });
  png.d128 = await render(128, { inset: 0.05 });
  png.d512 = await render(512, { inset: 0.05 });
} finally {
  await browser.close();
}

/** ICO container of PNG entries (accepted since Windows Vista). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

/** ICNS container of PNG entries (ic07 128, ic08 256, ic09 512, ic10 1024). */
function icns(entries) {
  const chunks = entries.map(([type, data]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'latin1');
    h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const body = Buffer.concat(chunks);
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'latin1');
  h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

writeFileSync(join(web, 'favicon.ico'), ico([16, 32, 48].map((size) => ({ size, data: png[size] }))));
writeFileSync(join(desktop, 'icon.ico'), ico([[16, png.d16], [32, png.d32], [48, png.d48], [256, png.d256]].map(([size, data]) => ({ size, data }))));
writeFileSync(join(desktop, 'icon.icns'), icns([['ic07', png.d128], ['ic08', png.d256], ['ic09', png.d512], ['ic10', png.desktop]]));
console.log('Bizmodel icons exported from docs/design/branding/bizmodel-mark.svg.');
