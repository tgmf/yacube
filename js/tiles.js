import * as THREE from 'three';

// Pictures for the cube's tiles and the room's walls, drawn on canvases.

export const BG = '#0b0d12';
const TEX = 512;
const SLOTS = [0, 1, 2, 3, 5, 6, 7, 8]; // tile indices around the centre (4), reading order
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const canvas2d = (size) => {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  return [cv, cv.getContext('2d')];
};

function texture(cv, anisotropy = 1) {
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  return map;
}

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function mix(hex, toward, t) {
  const a = rgb(hex), b = rgb(toward);
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

function wrap(ctx, text, maxWidth, maxLines) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (!line || ctx.measureText(test).width <= maxWidth) line = test;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = (last.includes(' ') ? last.replace(/\s+\S*$/, '') : last) + '…';
  }
  return lines;
}

function paintTile(ctx, spec, img) {
  const S = TEX, pad = 44, { kind, color } = spec;
  ctx.clearRect(0, 0, S, S);
  ctx.textBaseline = 'alphabetic';

  if (kind === 'title') {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = BG;
    ctx.textAlign = 'center';
    ctx.font = `700 62px ${FONT}`;
    const lines = wrap(ctx, spec.title, S - pad * 2, 3);
    const lh = 68, top = S / 2 - (lines.length * lh) / 2 + 48;
    lines.forEach((l, i) => ctx.fillText(l, S / 2, top + i * lh));
    ctx.font = `600 32px ${FONT}`;
    ctx.globalAlpha = 0.65;
    ctx.fillText(spec.kicker, S / 2, S - pad);
    ctx.fillText(spec.number, S / 2, pad + 28);
    ctx.globalAlpha = 1;
    return;
  }

  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, mix(color, BG, 0.7));
  g.addColorStop(1, mix(color, BG, 0.88));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);

  if (kind === 'empty') {
    ctx.fillStyle = mix(color, BG, 0.55);
    ctx.globalAlpha = 0.35;
    for (let y = 64; y < S; y += 64)
      for (let x = 64; x < S; x += 64) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    ctx.globalAlpha = 1;
    return;
  }

  if (img) {
    const k = Math.max(S / img.width, S / img.height);
    ctx.drawImage(img, (S - img.width * k) / 2, (S - img.height * k) / 2, img.width * k, img.height * k);
    const shade = ctx.createLinearGradient(0, S * 0.3, 0, S);
    shade.addColorStop(0, 'rgba(11,13,18,0)');
    shade.addColorStop(1, 'rgba(11,13,18,0.92)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, S, S);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  ctx.font = `600 28px ${FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '3px';
  ctx.fillText(String(spec.kicker || '').toUpperCase(), pad, pad + 24);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.textAlign = 'right';
  ctx.font = `400 44px ${FONT}`;
  ctx.fillText(kind === 'more' ? '→' : '↗', S - pad + 4, pad + 30);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#f2f4f8';
  ctx.font = `700 54px ${FONT}`;
  const lines = wrap(ctx, spec.title, S - pad * 2, 4);
  const lh = 62;
  lines.forEach((l, i) => ctx.fillText(l, pad, S - pad - (lines.length - 1 - i) * lh));
}

export function roundedSquare(size, radius) {
  const h = size / 2, r = radius, s = new THREE.Shape();
  s.moveTo(-h + r, -h);
  s.lineTo(h - r, -h); s.quadraticCurveTo(h, -h, h, -h + r);
  s.lineTo(h, h - r); s.quadraticCurveTo(h, h, h - r, h);
  s.lineTo(-h + r, h); s.quadraticCurveTo(-h, h, -h, h - r);
  s.lineTo(-h, -h + r); s.quadraticCurveTo(-h, -h, -h + r, -h);
  const geo = new THREE.ShapeGeometry(s, 6);
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / size + 0.5, pos.getY(i) / size + 0.5);
  return geo;
}

/** What each of a section's nine tiles shows. */
export function tileSpecs(section, index) {
  const specs = Array(9);
  const base = { section: index, color: section.color };
  const projects = section.projects;
  specs[4] = {
    ...base, kind: 'title', title: section.title,
    number: String(index + 1).padStart(2, '0'),
    kicker: `${projects.length} ${projects.length === 1 ? 'item' : 'items'}`,
  };
  const shown = projects.length > SLOTS.length ? SLOTS.length - 1 : projects.length;
  SLOTS.forEach((slot, i) => {
    if (i < shown) {
      const p = projects[i];
      specs[slot] = { ...base, kind: 'project', project: p, title: p.title, kicker: p.kicker ?? p.tags?.[0] };
    } else if (i === shown && projects.length > shown) {
      specs[slot] = { ...base, kind: 'more', title: `+${projects.length - shown} more`, kicker: 'See all' };
    } else {
      specs[slot] = { ...base, kind: 'empty' };
    }
  });
  return specs;
}

/** Texture for one tile; a project's image is drawn in when it has loaded. */
export function tileTexture(spec, anisotropy) {
  const [cv, ctx] = canvas2d(TEX);
  paintTile(ctx, spec);
  const map = texture(cv, anisotropy);
  const image = spec.project?.image;
  if (image) {
    const img = new Image();
    img.onload = () => { paintTile(ctx, spec, img); map.needsUpdate = true; };
    img.src = image;
  }
  return map;
}

/** A plain sticker in one colour, for the cube as a puzzle. */
export function stickerTexture(color) {
  const [cv, ctx] = canvas2d(16);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 16, 16);
  return texture(cv);
}

/** An inner wall of the room: dark, faintly gridded (the old wireframe), lit by its section's colour. */
export function wallTexture(color, anisotropy) {
  const S = 1024, [cv, ctx] = canvas2d(S);
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.05, S / 2, S / 2, S * 0.72);
  g.addColorStop(0, mix(color, BG, 0.84));
  g.addColorStop(1, '#06070a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 20; i++) {
    const p = (i / 20) * S;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke();
  }
  return texture(cv, anisotropy);
}

/** Soft shadow a hanging picture casts on the wall. */
export function shadowTexture() {
  const S = 256, [cv, ctx] = canvas2d(S);
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 36;
  ctx.shadowOffsetX = S * 4; // draw the box off-canvas so only its blurred shadow lands here
  ctx.fillRect(S * 0.18 - S * 4, S * 0.18, S * 0.64, S * 0.64);
  return texture(cv);
}
