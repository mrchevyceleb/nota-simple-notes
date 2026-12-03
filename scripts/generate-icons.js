import sharp from 'sharp';
import { writeFile } from 'fs/promises';

async function createIcon(size, isMaskable = false) {
  const corner = Math.floor(size * 0.328);
  const borderRadius = isMaskable ? 0 : Math.floor(size * 0.22);
  const spineX = Math.round(size * (isMaskable ? 0.164 : 0.117));
  const spineY = Math.round(size * (isMaskable ? 0.18 : 0.125));
  const spineW = Math.max(4, Math.round(size * 0.035));
  const spineH = size - spineY * 2;
  const fontSize = Math.round(size * (isMaskable ? 0.44 : 0.52));
  const textX = Math.round(size * 0.51);
  const textY = Math.round(size * (isMaskable ? 0.65 : 0.67));

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#F07B52"/>
          <stop offset="58%" stop-color="#D9552D"/>
          <stop offset="100%" stop-color="#B93E19"/>
        </linearGradient>
        ${isMaskable ? '' : `<clipPath id="clip"><rect width="${size}" height="${size}" rx="${borderRadius}"/></clipPath>`}
      </defs>
      <g ${isMaskable ? '' : 'clip-path="url(#clip)"'}>
        <rect width="${size}" height="${size}" fill="url(#bg)"/>
        <rect x="${spineX}" y="${spineY}" width="${spineW}" height="${spineH}" rx="${Math.round(spineW / 2)}" fill="#FFFDF8" fill-opacity="0.24"/>
        <path d="M${size} ${size - corner} L${size - corner} ${size} H${size} Z" fill="#FFF7EA" fill-opacity="0.42"/>
        <text x="${textX}" y="${textY}" text-anchor="middle" fill="#FFFDF8" font-family="Georgia, serif" font-weight="700" font-size="${fontSize}">N</text>
      </g>
    </svg>
  `;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function main() {
  console.log('Generating PWA icons...');

  const [icon192, icon512, iconMaskable512, appleTouch] = await Promise.all([
    createIcon(192, false),
    createIcon(512, false),
    createIcon(512, true),
    createIcon(180, true),
  ]);

  await Promise.all([
    writeFile('public/icon-192.png', icon192),
    writeFile('public/icon-512.png', icon512),
    writeFile('public/icon-maskable-512.png', iconMaskable512),
    writeFile('public/apple-touch-icon.png', appleTouch),
  ]);

  console.log('Generated icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png');
}

main().catch(console.error);
