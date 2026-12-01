import * as THREE from 'three';

export type VisorMood = 'idle' | 'working' | 'happy' | 'arcade';

function finalizeTexture(
  canvas: HTMLCanvasElement,
  maxAnisotropy: number,
  repeat?: [number, number],
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.max(1, maxAnisotropy);
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

export function createWoodPlankFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#181C24';
  ctx.fillRect(0, 0, 512, 512);

  const cols = 4;
  const rows = 8;
  const plankW = 512 / cols;
  const plankH = 512 / rows;

  for (let c = 0; c < cols; c++) {
    const yOffset = (c % 2) * (plankH * 0.5);
    for (let r = -1; r <= rows; r++) {
      const x = c * plankW;
      const y = r * plankH + yOffset;
      const shade = ((c * 7 + (r + 2) * 13) % 9) - 4;
      const baseR = 26 + shade;
      const baseG = 30 + shade;
      const baseB = 39 + shade;
      ctx.fillStyle = `rgb(${baseR}, ${baseG}, ${baseB})`;
      ctx.fillRect(x + 1, y + 1, plankW - 2, plankH - 2);

      // Subtle wood grain streaks
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.025)';
      ctx.lineWidth = 1;
      for (let g = 0; g < 5; g++) {
        const gx = x + 10 + ((c * 19 + g * 23) % Math.max(12, plankW - 20));
        ctx.beginPath();
        ctx.moveTo(gx, y + 3);
        ctx.bezierCurveTo(
          gx + 4,
          y + plankH * 0.35,
          gx - 4,
          y + plankH * 0.65,
          gx + 1,
          y + plankH - 3,
        );
        ctx.stroke();
      }

      // Plank seam
      ctx.strokeStyle = 'rgba(8, 10, 14, 0.72)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, plankW, plankH);
    }
  }

  return finalizeTexture(canvas, maxAnisotropy, [2.5, 2.5]);
}

export function createWovenRugTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#232B3A';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle cross-weave fabric grain
  ctx.fillStyle = 'rgba(255, 255, 255, 0.028)';
  for (let y = 0; y < 512; y += 6) {
    ctx.fillRect(0, y, 512, 2);
  }
  ctx.fillStyle = 'rgba(0, 0, 0, 0.08)';
  for (let x = 0; x < 512; x += 8) {
    ctx.fillRect(x, 0, 3, 512);
  }

  // Warm stitched perimeter border & studio corner geometry
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.38)';
  ctx.lineWidth = 8;
  ctx.strokeRect(22, 22, 468, 468);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 3;
  ctx.strokeRect(38, 38, 436, 436);

  // Subtle center diamond motif
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.14)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(256, 128);
  ctx.lineTo(384, 256);
  ctx.lineTo(256, 384);
  ctx.lineTo(128, 256);
  ctx.closePath();
  ctx.stroke();

  return finalizeTexture(canvas, maxAnisotropy);
}

export function createTabbyFurTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Warm ginger marmalade base
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#E07A1F');
  grad.addColorStop(0.55, '#D46B17');
  grad.addColorStop(1, '#F3DFC8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Organic tabby mackerel stripes
  ctx.strokeStyle = 'rgba(124, 45, 18, 0.42)';
  ctx.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const y = 20 + i * 24;
    ctx.lineWidth = 6 + (i % 2) * 3;
    ctx.beginPath();
    ctx.moveTo(18, y);
    ctx.quadraticCurveTo(128, y + (i % 2 === 0 ? 12 : -10), 238, y);
    ctx.stroke();
  }

  // Soft fur stippling
  for (let i = 0; i < 420; i++) {
    const px = (i * 53) % 256;
    const py = (i * 97) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 240, 220, 0.08)' : 'rgba(120, 53, 15, 0.08)';
    ctx.fillRect(px, py, 2, 5);
  }

  return finalizeTexture(canvas, maxAnisotropy);
}

export function createPressureGaugeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#F8FAFC';
  ctx.beginPath();
  ctx.arc(64, 64, 60, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 6;
  ctx.stroke();

  // Green brew zone arc
  ctx.strokeStyle = '#10B981';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(64, 64, 44, -Math.PI * 0.78, -Math.PI * 0.25);
  ctx.stroke();

  // Tick marks
  for (let i = 0; i <= 10; i++) {
    const a = -Math.PI * 1.2 + (i / 10) * Math.PI * 1.4;
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(64 + Math.cos(a) * 36, 64 + Math.sin(a) * 36);
    ctx.lineTo(64 + Math.cos(a) * 48, 64 + Math.sin(a) * 48);
    ctx.stroke();
  }

  // Needle
  ctx.strokeStyle = '#D97706';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(64, 64);
  ctx.lineTo(86, 36);
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(64, 64, 6, 0, Math.PI * 2);
  ctx.fill();

  return finalizeTexture(canvas, maxAnisotropy);
}

export function createClapperTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#11161F';
  ctx.fillRect(0, 0, 256, 192);

  // Diagonal slate stripes on top bar
  ctx.fillStyle = '#E2E8F0';
  for (let i = -1; i < 6; i++) {
    ctx.beginPath();
    const x = i * 48;
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 24, 0);
    ctx.lineTo(x + 8, 38);
    ctx.lineTo(x - 16, 38);
    ctx.closePath();
    ctx.fill();
  }

  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(16, 86);
  ctx.lineTo(240, 86);
  ctx.moveTo(16, 134);
  ctx.lineTo(240, 134);
  ctx.stroke();

  ctx.fillStyle = '#F59E0B';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('CUT', 20, 74);
  ctx.fillStyle = '#CBD5E1';
  ctx.font = 'bold 18px monospace';
  ctx.fillText('SCENE 04  TAKE 02', 20, 118);
  ctx.fillStyle = '#94A3B8';
  ctx.font = '15px sans-serif';
  ctx.fillText('CUTCRAFT STUDIO', 20, 166);

  return finalizeTexture(canvas, maxAnisotropy);
}

export function createStoryboardTexture(
  cardIndex: number,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1C2331';
  ctx.fillRect(0, 0, 256, 320);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 312);

  const accents = ['#F59E0B', '#06B6D4', '#E2E8F0', '#38BDF8'];
  const labels = ['01 HOOK', '02 BEAT', '03 CUT', '04 CTA'];
  const accent = accents[cardIndex % accents.length];

  // Thumbnail frame with subtle horizon illustration
  ctx.fillStyle = '#0E131C';
  ctx.fillRect(20, 22, 216, 150);
  const skyGrad = ctx.createLinearGradient(20, 22, 20, 172);
  skyGrad.addColorStop(0, '#162032');
  skyGrad.addColorStop(1, '#0B0F17');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(22, 24, 212, 146);

  // Miniature focal silhouette inside card
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.28;
  ctx.beginPath();
  ctx.arc(128, 92, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(36, 36, 184, 122);
  ctx.setLineDash([]);

  ctx.fillStyle = accent;
  ctx.font = 'bold 18px sans-serif';
  ctx.fillText(labels[cardIndex % labels.length], 24, 204);

  ctx.fillStyle = '#64748B';
  ctx.fillRect(24, 222, 198, 9);
  ctx.fillRect(24, 242, 168, 9);
  ctx.fillRect(24, 262, 128, 9);

  // Top tape/pin mark
  ctx.fillStyle = '#F59E0B';
  ctx.beginPath();
  ctx.arc(128, 13, 6, 0, Math.PI * 2);
  ctx.fill();

  return finalizeTexture(canvas, maxAnisotropy);
}

export function createMarqueeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, '#09111E');
  grad.addColorStop(0.5, '#132036');
  grad.addColorStop(1, '#09111E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 64);

  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 56);
  ctx.fillStyle = '#FBBF24';
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CUT ARCADE', 128, 33);

  return finalizeTexture(canvas, maxAnisotropy);
}

export function drawRobotVisorFace(
  ctx: CanvasRenderingContext2D,
  mood: VisorMood,
  isBlinking: boolean,
  phase: number,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;

  ctx.fillStyle = '#070B12';
  ctx.fillRect(0, 0, w, h);

  // Faint CRT scanlines
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 2);
  }

  const eyeColor = mood === 'working' ? '#F59E0B' : '#22D3EE';
  const glowColor = mood === 'working' ? 'rgba(245, 158, 11, 0.35)' : 'rgba(34, 211, 238, 0.35)';

  ctx.save();
  ctx.shadowColor = glowColor;
  ctx.shadowBlur = 18;
  ctx.fillStyle = eyeColor;
  ctx.strokeStyle = eyeColor;
  ctx.lineCap = 'round';

  const leftX = w * 0.32;
  const rightX = w * 0.68;
  const eyeY = h * 0.48;

  if (isBlinking) {
    ctx.lineWidth = 7;
    [leftX, rightX].forEach((ex) => {
      ctx.beginPath();
      ctx.moveTo(ex - 20, eyeY);
      ctx.lineTo(ex + 20, eyeY);
      ctx.stroke();
    });
  } else if (mood === 'happy') {
    // Warm happy crescent eyes when petting Pixel
    ctx.lineWidth = 8;
    [leftX, rightX].forEach((ex) => {
      ctx.beginPath();
      ctx.arc(ex, eyeY + 8, 20, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    });
  } else if (mood === 'working') {
    // Focused visor eyes + tiny timeline scan bar
    const drawRoundedEye = (ex: number) => {
      ctx.beginPath();
      ctx.roundRect(ex - 20, eyeY - 12, 40, 22, 9);
      ctx.fill();
      ctx.fillStyle = '#FFFBEB';
      ctx.beginPath();
      ctx.arc(ex + Math.sin(phase * 3) * 6, eyeY - 3, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = eyeColor;
    };
    drawRoundedEye(leftX);
    drawRoundedEye(rightX);

    // Mini audio/render wave at visor bottom
    ctx.fillStyle = 'rgba(245, 158, 11, 0.65)';
    for (let i = 0; i < 7; i++) {
      const bh = 4 + Math.abs(Math.sin(phase * 7 + i * 0.7)) * 10;
      ctx.fillRect(w * 0.36 + i * 11, h * 0.8 - bh, 6, bh);
    }
  } else {
    // Friendly expressive rounded eyes with specular dot
    const lookShiftX = mood === 'arcade' ? Math.sin(phase * 5) * 6 : Math.sin(phase * 0.8) * 3;
    const drawRoundedEye = (ex: number) => {
      ctx.beginPath();
      ctx.roundRect(ex - 18, eyeY - 18, 36, 36, 13);
      ctx.fill();
      ctx.fillStyle = '#ECFEFF';
      ctx.beginPath();
      ctx.arc(ex + lookShiftX - 5, eyeY - 7, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = eyeColor;
    };
    drawRoundedEye(leftX);
    drawRoundedEye(rightX);
  }

  ctx.restore();
}

export function drawArcadeScreen(
  ctx: CanvasRenderingContext2D,
  isPlaying: boolean,
  phase: number,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.fillStyle = '#070B14';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(6, 182, 212, 0.08)';
  for (let y = 0; y < h; y += 8) {
    ctx.fillRect(0, y, w, 2);
  }

  ctx.fillStyle = '#F59E0B';
  ctx.font = 'bold 16px monospace';
  ctx.fillText(isPlaying ? '1P  04280' : 'INSERT COIN', 16, 26);

  const blockColors = ['#F59E0B', '#06B6D4', '#38BDF8', '#E2E8F0'];
  for (let row = 0; row < 4; row++) {
    ctx.fillStyle = blockColors[row];
    for (let col = 0; col < 6; col++) {
      if (isPlaying && (row + col + Math.floor(phase * 2)) % 7 === 0) continue;
      ctx.fillRect(18 + col * 36, 44 + row * 16, 30, 10);
    }
  }

  const paddleX = w * 0.5 + Math.sin(phase * (isPlaying ? 4.2 : 1.3)) * (w * 0.28) - 28;
  ctx.fillStyle = '#22D3EE';
  ctx.fillRect(paddleX, h - 28, 56, 10);

  const ballX = w * 0.5 + Math.cos(phase * (isPlaying ? 5.1 : 1.7)) * (w * 0.34);
  const ballY = 122 + Math.abs(Math.sin(phase * (isPlaying ? 3.8 : 1.4))) * 62;
  ctx.fillStyle = '#FBBF24';
  ctx.fillRect(ballX - 5, ballY - 5, 10, 10);
}

export function drawMonitorScreen(
  ctx: CanvasRenderingContext2D,
  mode: 'idle' | 'working',
  phase: number,
  side: 'left' | 'right',
  stageText?: string,
): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;

  ctx.fillStyle = '#090D14';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#141B26';
  ctx.fillRect(0, 0, w, 24);
  ctx.fillStyle = mode === 'working' ? '#F59E0B' : '#06B6D4';
  ctx.fillRect(12, 8, 48, 8);

  if (mode === 'idle') {
    ctx.strokeStyle = 'rgba(6, 182, 212, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 16; x < w - 16; x += 6) {
      const y = h * 0.52 + Math.sin(x * 0.04 + phase * 1.4 + (side === 'right' ? 1.5 : 0)) * 18;
      if (x === 16) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(side === 'left' ? 'STANDBY DECK' : '9:16 SAFE ZONE', 20, 56);
    return;
  }

  if (side === 'left') {
    ctx.fillStyle = '#F3F4F6';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(stageText || 'EDITING TIMELINE', 16, 52);

    const bars = 24;
    const bw = (w - 32) / bars;
    for (let i = 0; i < bars; i++) {
      const barH = 16 + Math.abs(Math.sin(phase * 5 + i * 0.55)) * 54;
      ctx.fillStyle = i % 3 === 0 ? '#F59E0B' : '#06B6D4';
      ctx.fillRect(16 + i * bw, 138 - barH, bw - 4, barH);
    }

    ctx.fillStyle = '#1E293B';
    ctx.fillRect(16, 152, w - 32, 24);
    ctx.fillStyle = '#06B6D4';
    ctx.fillRect(20, 156, 70, 16);
    ctx.fillStyle = '#F59E0B';
    ctx.fillRect(96, 156, 95, 16);
    ctx.fillRect(198, 156, 65, 16);
  } else {
    const previewW = 74;
    const previewH = 128;
    ctx.fillStyle = '#111827';
    ctx.fillRect(w - previewW - 18, 36, previewW, previewH);
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 2;
    ctx.strokeRect(w - previewW - 18, 36, previewW, previewH);

    ctx.fillStyle = '#F59E0B';
    const capW = 44 + Math.sin(phase * 6) * 8;
    ctx.fillRect(w - previewW - 18 + (previewW - capW) / 2, 128, capW, 10);

    const widths = [110, 88, 124, 72, 105, 92];
    widths.forEach((lw, idx) => {
      ctx.fillStyle = idx % 2 === 0 ? '#38BDF8' : '#94A3B8';
      const pulseOffset = Math.sin(phase * 4 + idx) * 6;
      ctx.fillRect(16, 44 + idx * 20, Math.max(40, lw + pulseOffset), 8);
    });
  }
}
