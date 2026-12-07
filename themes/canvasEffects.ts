import { AnimatedEffectId, ColorMode } from './types';

// Deterministic PRNG so static frames and restarts always look composed and calm
function seeded(index: number, salt: number): number {
  const x = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function drawAnimatedEffect(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  effect: AnimatedEffectId,
  mode: ColorMode
): void {
  ctx.clearRect(0, 0, width, height);
  const dark = mode === 'dark';

  switch (effect) {
    case 'aurora':
      drawAurora(ctx, width, height, timeSec, dark);
      break;
    case 'neon-mesh':
      drawNeonMesh(ctx, width, height, timeSec, dark);
      break;
    case 'fireflies':
      drawFireflies(ctx, width, height, timeSec, dark);
      break;
    case 'sunbeams':
      drawSunbeams(ctx, width, height, timeSec, dark);
      break;
    case 'rain':
      drawRain(ctx, width, height, timeSec, dark);
      break;
    case 'starfield':
      drawStarfield(ctx, width, height, timeSec, dark);
      break;
    case 'waves':
      drawWaves(ctx, width, height, timeSec, dark);
      break;
    case 'matrix':
      drawMatrix(ctx, width, height, timeSec, dark);
      break;
  }
}

function drawAurora(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  const ribbons = dark
    ? [
        { y: 0.24, amp: 0.08, speed: 0.22, color: 'rgba(45, 212, 191, 0.24)', color2: 'rgba(14, 165, 233, 0.06)' },
        { y: 0.42, amp: 0.10, speed: -0.17, color: 'rgba(139, 92, 246, 0.20)', color2: 'rgba(56, 189, 248, 0.05)' },
        { y: 0.62, amp: 0.07, speed: 0.14, color: 'rgba(52, 211, 153, 0.15)', color2: 'rgba(167, 139, 250, 0.04)' },
      ]
    : [
        { y: 0.22, amp: 0.07, speed: 0.20, color: 'rgba(20, 184, 166, 0.16)', color2: 'rgba(56, 189, 248, 0.04)' },
        { y: 0.46, amp: 0.09, speed: -0.15, color: 'rgba(124, 58, 237, 0.11)', color2: 'rgba(45, 212, 191, 0.03)' },
        { y: 0.68, amp: 0.06, speed: 0.12, color: 'rgba(16, 185, 129, 0.11)', color2: 'rgba(99, 102, 241, 0.03)' },
      ];

  ctx.save();
  ctx.globalCompositeOperation = dark ? 'screen' : 'source-over';
  for (let r = 0; r < ribbons.length; r++) {
    const rb = ribbons[r];
    const baseY = h * rb.y;
    const bandHeight = h * 0.34;
    const grad = ctx.createLinearGradient(0, baseY - bandHeight * 0.5, 0, baseY + bandHeight);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.38, rb.color);
    grad.addColorStop(0.74, rb.color2);
    grad.addColorStop(1, 'rgba(0,0,0,0)');

    ctx.beginPath();
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * w;
      const phase = t * rb.speed + i * 0.62 + r * 1.9;
      const y = baseY + Math.sin(phase) * h * rb.amp + Math.cos(phase * 0.6) * h * 0.03;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.lineTo(w, baseY + bandHeight);
    ctx.lineTo(0, baseY + bandHeight);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.restore();
}

function drawNeonMesh(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  const orbs = dark
    ? [
        { cx: 0.22, cy: 0.24, rx: 0.12, ry: 0.10, sx: 0.19, sy: 0.14, rad: 0.48, c: 'rgba(34, 211, 238, 0.25)' },
        { cx: 0.78, cy: 0.28, rx: 0.11, ry: 0.12, sx: -0.15, sy: 0.18, rad: 0.46, c: 'rgba(232, 121, 249, 0.23)' },
        { cx: 0.64, cy: 0.78, rx: 0.14, ry: 0.10, sx: 0.13, sy: -0.16, rad: 0.50, c: 'rgba(99, 102, 241, 0.24)' },
        { cx: 0.24, cy: 0.76, rx: 0.10, ry: 0.09, sx: -0.17, sy: -0.13, rad: 0.40, c: 'rgba(56, 189, 248, 0.18)' },
      ]
    : [
        { cx: 0.22, cy: 0.22, rx: 0.11, ry: 0.09, sx: 0.18, sy: 0.14, rad: 0.48, c: 'rgba(6, 182, 212, 0.18)' },
        { cx: 0.78, cy: 0.26, rx: 0.10, ry: 0.11, sx: -0.14, sy: 0.17, rad: 0.46, c: 'rgba(217, 70, 239, 0.14)' },
        { cx: 0.62, cy: 0.78, rx: 0.12, ry: 0.09, sx: 0.13, sy: -0.15, rad: 0.48, c: 'rgba(99, 102, 241, 0.15)' },
      ];

  const diag = Math.max(w, h);
  ctx.save();
  ctx.globalCompositeOperation = dark ? 'screen' : 'source-over';
  for (const o of orbs) {
    const x = w * (o.cx + Math.sin(t * o.sx) * o.rx);
    const y = h * (o.cy + Math.cos(t * o.sy) * o.ry);
    const radius = diag * o.rad;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
    grad.addColorStop(0, o.c);
    grad.addColorStop(0.55, o.c.replace(/[\d.]+\)$/, '0.06)'));
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFireflies(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  // Subtle warm hearth ambient glow from bottom
  const hearth = ctx.createRadialGradient(w * 0.5, h * 1.05, 0, w * 0.5, h * 1.05, Math.max(w, h) * 0.75);
  hearth.addColorStop(0, dark ? 'rgba(234, 138, 42, 0.22)' : 'rgba(217, 119, 6, 0.12)');
  hearth.addColorStop(0.5, dark ? 'rgba(180, 83, 9, 0.08)' : 'rgba(245, 158, 11, 0.04)');
  hearth.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = hearth;
  ctx.fillRect(0, 0, w, h);

  const count = 26;
  for (let i = 0; i < count; i++) {
    const baseX = seeded(i, 1) * w;
    const baseY = seeded(i, 2) * h;
    const driftX = Math.sin(t * (0.16 + seeded(i, 3) * 0.22) + i * 2.1) * (28 + seeded(i, 4) * 42);
    const driftY = Math.cos(t * (0.14 + seeded(i, 5) * 0.18) + i * 1.7) * (24 + seeded(i, 6) * 36) - ((t * (4 + seeded(i, 7) * 5) + i * 37) % (h + 60));
    const x = ((baseX + driftX) % w + w) % w;
    const y = ((baseY + driftY) % h + h) % h;
    const pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (0.65 + seeded(i, 8) * 0.9) + i * 3.1));
    const radius = (dark ? 10 : 8) + seeded(i, 9) * 14;

    const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
    if (dark) {
      grad.addColorStop(0, `rgba(255, 224, 145, ${(0.72 * pulse).toFixed(3)})`);
      grad.addColorStop(0.35, `rgba(245, 158, 11, ${(0.28 * pulse).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    } else {
      grad.addColorStop(0, `rgba(217, 119, 6, ${(0.34 * pulse).toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(245, 158, 11, ${(0.12 * pulse).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawSunbeams(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  ctx.save();
  const beams = [
    { x: 0.14, width: 0.18, sway: 0.03, speed: 0.18, alpha: dark ? 0.10 : 0.18 },
    { x: 0.42, width: 0.22, sway: 0.04, speed: 0.14, alpha: dark ? 0.08 : 0.15 },
    { x: 0.72, width: 0.16, sway: 0.025, speed: 0.21, alpha: dark ? 0.07 : 0.13 },
  ];

  for (let i = 0; i < beams.length; i++) {
    const b = beams[i];
    const topX = w * (b.x + Math.sin(t * b.speed + i * 1.4) * b.sway);
    const beamW = w * b.width;
    const slant = w * 0.24;

    const grad = ctx.createLinearGradient(topX, 0, topX + slant, h);
    const rgb = dark ? '245, 180, 65' : '255, 214, 102';
    grad.addColorStop(0, `rgba(${rgb}, ${b.alpha})`);
    grad.addColorStop(0.55, `rgba(${rgb}, ${(b.alpha * 0.45).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);

    ctx.beginPath();
    ctx.moveTo(topX, 0);
    ctx.lineTo(topX + beamW, 0);
    ctx.lineTo(topX + beamW + slant, h);
    ctx.lineTo(topX + slant, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  // Gentle floating dust motes catching sunlight
  const motes = 24;
  for (let i = 0; i < motes; i++) {
    const x = ((seeded(i, 11) * w + Math.sin(t * 0.25 + i) * 24) % w + w) % w;
    const y = ((seeded(i, 12) * h - t * (5 + seeded(i, 13) * 6)) % h + h) % h;
    const alpha = (dark ? 0.26 : 0.34) * (0.45 + 0.55 * Math.sin(t * 0.8 + i * 2.3));
    const r = 1.4 + seeded(i, 14) * 2.2;
    ctx.fillStyle = dark ? `rgba(253, 224, 138, ${alpha.toFixed(3)})` : `rgba(217, 138, 22, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawRain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  // Soft distant warm & cyan window bokeh
  const bokehs = dark
    ? [
        { x: 0.2, y: 0.35, r: 90, c: 'rgba(56, 189, 248, 0.10)' },
        { x: 0.78, y: 0.62, r: 110, c: 'rgba(251, 191, 36, 0.08)' },
        { x: 0.52, y: 0.24, r: 85, c: 'rgba(129, 140, 248, 0.08)' },
      ]
    : [
        { x: 0.24, y: 0.32, r: 100, c: 'rgba(56, 189, 248, 0.09)' },
        { x: 0.76, y: 0.65, r: 110, c: 'rgba(99, 102, 241, 0.07)' },
      ];
  for (const bk of bokehs) {
    const grad = ctx.createRadialGradient(w * bk.x, h * bk.y, 0, w * bk.x, h * bk.y, bk.r);
    grad.addColorStop(0, bk.c);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(w * bk.x, h * bk.y, bk.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Calm diagonal raindrops gliding down glass
  const drops = 42;
  ctx.lineCap = 'round';
  for (let i = 0; i < drops; i++) {
    const speed = 34 + seeded(i, 21) * 48;
    const len = 18 + seeded(i, 22) * 32;
    const startX = seeded(i, 23) * (w + 120) - 60;
    const offset = (t * speed + seeded(i, 24) * (h + 200)) % (h + 140);
    const x = startX + offset * 0.14;
    const y = offset - 70;
    const alpha = (dark ? 0.18 : 0.16) + seeded(i, 25) * 0.14;

    ctx.strokeStyle = dark
      ? `rgba(186, 230, 253, ${alpha.toFixed(3)})`
      : `rgba(37, 99, 166, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 1 + seeded(i, 26) * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len * 0.14, y + len);
    ctx.stroke();
  }

  // Gentle soft glass ripples
  for (let i = 0; i < 6; i++) {
    const cycle = (t * 0.22 + seeded(i, 27) * 5) % 1;
    const rx = seeded(i, 28) * w;
    const ry = seeded(i, 29) * h;
    const radius = 4 + cycle * 26;
    const alpha = (1 - cycle) * (dark ? 0.16 : 0.12);
    ctx.strokeStyle = dark
      ? `rgba(125, 211, 252, ${alpha.toFixed(3)})`
      : `rgba(37, 99, 166, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(rx, ry, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawStarfield(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  // Subtle nebula clouds
  const n1 = ctx.createRadialGradient(w * 0.28, h * 0.24, 0, w * 0.28, h * 0.24, Math.max(w, h) * 0.5);
  n1.addColorStop(0, dark ? 'rgba(99, 102, 241, 0.18)' : 'rgba(99, 102, 241, 0.11)');
  n1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = n1;
  ctx.fillRect(0, 0, w, h);

  const n2 = ctx.createRadialGradient(w * 0.78, h * 0.78, 0, w * 0.78, h * 0.78, Math.max(w, h) * 0.45);
  n2.addColorStop(0, dark ? 'rgba(250, 204, 21, 0.09)' : 'rgba(234, 179, 8, 0.08)');
  n2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = n2;
  ctx.fillRect(0, 0, w, h);

  const stars = 72;
  for (let i = 0; i < stars; i++) {
    const speed = 1.6 + seeded(i, 31) * 3.4;
    const x = ((seeded(i, 32) * w + t * speed) % w + w) % w;
    const y = ((seeded(i, 33) * h - t * speed * 0.35) % h + h) % h;
    const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (0.7 + seeded(i, 34) * 1.1) + i * 2.7));
    const r = 0.8 + seeded(i, 35) * 1.6;
    const isGold = seeded(i, 36) > 0.78;
    const baseRgb = dark
      ? isGold
        ? '253, 224, 71'
        : '224, 231, 255'
      : isGold
        ? '180, 120, 16'
        : '79, 70, 229';
    ctx.fillStyle = `rgba(${baseRgb}, ${((dark ? 0.68 : 0.32) * twinkle).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawWaves(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  const layers = dark
    ? [
        { y: 0.45, amp: 24, freq: 0.0042, speed: 0.35, color: 'rgba(56, 189, 248, 0.11)' },
        { y: 0.58, amp: 28, freq: 0.0034, speed: -0.28, color: 'rgba(14, 165, 233, 0.12)' },
        { y: 0.72, amp: 22, freq: 0.0048, speed: 0.24, color: 'rgba(45, 212, 191, 0.10)' },
        { y: 0.84, amp: 18, freq: 0.0038, speed: -0.20, color: 'rgba(56, 189, 248, 0.13)' },
      ]
    : [
        { y: 0.48, amp: 22, freq: 0.0042, speed: 0.32, color: 'rgba(56, 189, 248, 0.13)' },
        { y: 0.62, amp: 26, freq: 0.0034, speed: -0.26, color: 'rgba(14, 165, 233, 0.11)' },
        { y: 0.76, amp: 20, freq: 0.0048, speed: 0.22, color: 'rgba(20, 184, 166, 0.10)' },
        { y: 0.88, amp: 16, freq: 0.0038, speed: -0.18, color: 'rgba(2, 132, 199, 0.10)' },
      ];

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    ctx.beginPath();
    const baseY = h * layer.y;
    ctx.moveTo(0, h);
    for (let x = 0; x <= w + 24; x += 24) {
      const y =
        baseY +
        Math.sin(x * layer.freq + t * layer.speed + l * 1.5) * layer.amp +
        Math.cos(x * layer.freq * 0.5 - t * layer.speed * 0.6) * (layer.amp * 0.45);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = layer.color;
    ctx.fill();
  }
}

const MATRIX_GLYPHS = '01.:+/|-><=*';

function drawMatrix(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  dark: boolean
) {
  // Subtle phosphor scan beam gliding down very slowly
  const scanY = ((t * 28) % (h + 180)) - 90;
  const scanGrad = ctx.createLinearGradient(0, scanY - 70, 0, scanY + 70);
  scanGrad.addColorStop(0, 'rgba(0,0,0,0)');
  scanGrad.addColorStop(0.5, dark ? 'rgba(52, 211, 153, 0.08)' : 'rgba(21, 128, 61, 0.055)');
  scanGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = scanGrad;
  ctx.fillRect(0, scanY - 70, w, 140);

  // Sparse, calm drifting monospace characters
  const colSpacing = 44;
  const cols = Math.min(36, Math.ceil(w / colSpacing));
  ctx.font = '500 12px "IBM Plex Mono", "JetBrains Mono", monospace';
  ctx.textAlign = 'center';

  for (let c = 0; c < cols; c++) {
    const x = c * colSpacing + colSpacing * 0.5;
    const speed = 16 + seeded(c, 41) * 20;
    const headY = ((t * speed + seeded(c, 42) * h * 1.5) % (h + 160)) - 80;
    const trailLen = 4 + Math.floor(seeded(c, 43) * 4);

    for (let k = 0; k < trailLen; k++) {
      const y = headY - k * 18;
      if (y < -20 || y > h + 20) continue;
      const glyphIdx = Math.floor(seeded(c * 13 + k, Math.floor(t * 0.7)) * MATRIX_GLYPHS.length);
      const fade = (1 - k / trailLen) * (dark ? 0.24 : 0.14);
      ctx.fillStyle = dark
        ? `rgba(74, 222, 128, ${fade.toFixed(3)})`
        : `rgba(17, 112, 55, ${fade.toFixed(3)})`;
      ctx.fillText(MATRIX_GLYPHS[glyphIdx], x, y);
    }
  }
}
