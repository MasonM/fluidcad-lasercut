#!/usr/bin/env node
/**
 * Render 3D shaded isometric PNGs and flat/packed SVG previews for README.md
 * directly from the FluidCAD example models in ./examples/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { FluidCadServer, LocalSceneHost } from 'fluidcad/server/api';
import { processFlatManifest } from '../dist/index.js';

const ROOT = resolve(import.meta.dirname, '..');
const EXAMPLES_DIR = resolve(ROOT, 'examples');
const OUT_DIR = resolve(ROOT, 'readme');

// Clean CAD material palette (warm birch/plywood & soft complementary tones so mating joints read clearly).
const PALETTE = [
  [226, 189, 138], // warm birch
  [124, 174, 214], // CAD steel blue
  [217, 152, 114], // warm terracotta wood
  [143, 193, 158], // sage green
  [212, 182, 122], // golden maple
  [167, 154, 206], // soft slate lavender
];

// ─── Minimal Lossless PNG Encoder ───────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ─── Binary / ASCII STL Parser ──────────────────────────────────────────────

function parseStl(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tris = [];

  if (buf.length >= 84) {
    const count = buf.readUInt32LE(80);
    if (84 + count * 50 === buf.length) {
      let off = 84;
      for (let i = 0; i < count; i++) {
        const nx = buf.readFloatLE(off);
        const ny = buf.readFloatLE(off + 4);
        const nz = buf.readFloatLE(off + 8);
        const ax = buf.readFloatLE(off + 12);
        const ay = buf.readFloatLE(off + 16);
        const az = buf.readFloatLE(off + 20);
        const bx = buf.readFloatLE(off + 24);
        const by = buf.readFloatLE(off + 28);
        const bz = buf.readFloatLE(off + 32);
        const cx = buf.readFloatLE(off + 36);
        const cy = buf.readFloatLE(off + 40);
        const cz = buf.readFloatLE(off + 44);
        tris.push({ n: [nx, ny, nz], a: [ax, ay, az], b: [bx, by, bz], c: [cx, cy, cz] });
        off += 50;
      }
      return tris;
    }
  }

  // Fallback: ASCII STL
  const text = buf.toString('utf8');
  const re =
    /facet\s+normal\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)[\s\S]*?vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/g;
  for (const m of text.matchAll(re)) {
    const v = m.slice(1, 13).map(Number);
    tris.push({
      n: [v[0], v[1], v[2]],
      a: [v[3], v[4], v[5]],
      b: [v[6], v[7], v[8]],
      c: [v[9], v[10], v[11]],
    });
  }
  return tris;
}

function applyQuat(v, q) {
  const [vx, vy, vz] = v;
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

function transformTris(tris, pos, quat, color) {
  const out = [];
  for (const t of tris) {
    const a = applyQuat(t.a, quat);
    const b = applyQuat(t.b, quat);
    const c = applyQuat(t.c, quat);
    a[0] += pos.x; a[1] += pos.y; a[2] += pos.z;
    b[0] += pos.x; b[1] += pos.y; b[2] += pos.z;
    c[0] += pos.x; c[1] += pos.y; c[2] += pos.z;

    // Recompute geometric unit normal
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-10) continue;
    nx /= len; ny /= len; nz /= len;
    out.push({ a, b, c, n: [nx, ny, nz], color });
  }
  return out;
}

// ─── Software 2x Supersampled Shaded CAD Renderer ───────────────────────────

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function quantKey(p) {
  return `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
}

/** Extract sharp CAD crease edges (dihedral > ~25 deg or boundary edges) per mesh. */
function extractCreaseEdges(meshTris) {
  const edgeMap = new Map();
  const pairs = [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'a'],
  ];
  for (const t of meshTris) {
    for (const [p1k, p2k] of pairs) {
      const p1 = t[p1k];
      const p2 = t[p2k];
      const k1 = quantKey(p1);
      const k2 = quantKey(p2);
      if (k1 === k2) continue;
      const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, { p1, p2, n1: t.n, sharp: false, count: 1 });
      } else {
        existing.count += 1;
        if (dot3(existing.n1, t.n) < 0.9) {
          existing.sharp = true;
        }
      }
    }
  }
  const edges = [];
  for (const e of edgeMap.values()) {
    if (e.sharp || e.count === 1) {
      edges.push([e.p1, e.p2]);
    }
  }
  return edges;
}

function renderMeshesToPng(meshes, { width = 900, height = 560, azimuthDeg = -38, elevationDeg = 28 } = {}) {
  const ss = 2; // 2x2 supersampling
  const W = width * ss;
  const H = height * ss;

  const allTris = meshes.flat();
  if (allTris.length === 0) {
    throw new Error('No triangles to render');
  }

  // Camera basis (orthographic isometric view looking toward origin)
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  // Direction FROM target TO camera
  const viewDir = normalize3([
    Math.cos(el) * Math.sin(az),
    -Math.cos(el) * Math.cos(az),
    Math.sin(el),
  ]);
  const worldUp = [0, 0, 1];
  const right = normalize3(cross3(worldUp, viewDir));
  const up = normalize3(cross3(viewDir, right));

  // Project all vertices into camera space to auto-fit tightly with padding
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minD = Infinity, maxD = -Infinity;

  const projectCam = (p) => [dot3(p, right), dot3(p, up), dot3(p, viewDir)];

  for (const t of allTris) {
    for (const p of [t.a, t.b, t.c]) {
      const [u, v, d] = projectCam(p);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
  }

  const spanU = Math.max(1e-3, maxU - minU);
  const spanV = Math.max(1e-3, maxV - minV);
  const spanD = Math.max(1e-3, maxD - minD);
  const pad = 0.09;
  const scale = Math.min((W * (1 - 2 * pad)) / spanU, (H * (1 - 2 * pad)) / spanV);
  const cx = (minU + maxU) / 2;
  const cy = (minV + maxV) / 2;

  const toScreen = (p) => {
    const [u, v, d] = projectCam(p);
    return [W / 2 + (u - cx) * scale, H / 2 - (v - cy) * scale, d];
  };

  // Studio background (clean light neutral gradient that reads well in GitHub light & dark modes)
  const colorBuf = new Uint8Array(W * H * 3);
  const depthBuf = new Float32Array(W * H);
  depthBuf.fill(-Infinity);

  for (let y = 0; y < H; y++) {
    const f = y / (H - 1);
    const bgR = Math.round(248 - f * 8);
    const bgG = Math.round(249 - f * 7);
    const bgB = Math.round(251 - f * 5);
    const rowOff = y * W * 3;
    for (let x = 0; x < W; x++) {
      const o = rowOff + x * 3;
      colorBuf[o] = bgR;
      colorBuf[o + 1] = bgG;
      colorBuf[o + 2] = bgB;
    }
  }

  // Three-point CAD studio lights in camera-aligned world space
  const keyLight = normalize3([
    right[0] * 0.45 + up[0] * 0.65 + viewDir[0] * 0.65,
    right[1] * 0.45 + up[1] * 0.65 + viewDir[1] * 0.65,
    right[2] * 0.45 + up[2] * 0.65 + viewDir[2] * 0.65,
  ]);
  const fillLight = normalize3([
    -right[0] * 0.7 + up[0] * 0.25 + viewDir[0] * 0.4,
    -right[1] * 0.7 + up[1] * 0.25 + viewDir[1] * 0.4,
    -right[2] * 0.7 + up[2] * 0.25 + viewDir[2] * 0.4,
  ]);
  const halfVec = normalize3([
    keyLight[0] + viewDir[0],
    keyLight[1] + viewDir[1],
    keyLight[2] + viewDir[2],
  ]);

  // Rasterize triangles with Z-buffer
  for (const t of allTris) {
    const p0 = toScreen(t.a);
    const p1 = toScreen(t.b);
    const p2 = toScreen(t.c);

    // Compute shading (handle two-sided normals cleanly if any triangle is flipped)
    let n = t.n;
    if (dot3(n, viewDir) < 0) {
      n = [-n[0], -n[1], -n[2]];
    }
    const diffKey = Math.max(0, dot3(n, keyLight));
    const diffFill = Math.max(0, dot3(n, fillLight));
    const hemi = 0.5 + 0.5 * n[2];
    const spec = Math.pow(Math.max(0, dot3(n, halfVec)), 28) * 0.14;
    const lum = 0.32 + 0.14 * hemi + 0.46 * diffKey + 0.16 * diffFill;

    const r = Math.min(255, Math.round(t.color[0] * lum + 255 * spec));
    const g = Math.min(255, Math.round(t.color[1] * lum + 255 * spec));
    const b = Math.min(255, Math.round(t.color[2] * lum + 255 * spec));

    const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    if (Math.abs(area) < 1e-6) continue;
    const invArea = 1 / area;

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((p1[0] - px) * (p2[1] - py) - (p2[0] - px) * (p1[1] - py)) * invArea;
        const w1 = ((p2[0] - px) * (p0[1] - py) - (p0[0] - px) * (p2[1] - py)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;

        const z = w0 * p0[2] + w1 * p1[2] + w2 * p2[2];
        const idx = y * W + x;
        if (z > depthBuf[idx]) {
          depthBuf[idx] = z;
          const o = idx * 3;
          colorBuf[o] = r;
          colorBuf[o + 1] = g;
          colorBuf[o + 2] = b;
        }
      }
    }
  }

  // Draw crisp depth-tested CAD crease edges on top
  const depthBias = spanD * 0.0045;
  const edgeR = 44, edgeG = 52, edgeB = 64;
  const radius = 1; // 2x supersampled => crisp ~1px final stroke

  for (const meshTris of meshes) {
    const edges = extractCreaseEdges(meshTris);
    for (const [a, b] of edges) {
      const p0 = toScreen(a);
      const p1 = toScreen(b);
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 1.5));
      for (let s = 0; s <= steps; s++) {
        const f = s / steps;
        const px = Math.round(p0[0] + dx * f);
        const py = Math.round(p0[1] + dy * f);
        const pz = p0[2] + (p1[2] - p0[2]) * f + depthBias;
        for (let oy = -radius; oy <= radius; oy++) {
          const y = py + oy;
          if (y < 0 || y >= H) continue;
          for (let ox = -radius; ox <= radius; ox++) {
            const x = px + ox;
            if (x < 0 || x >= W) continue;
            if (ox * ox + oy * oy > 1) continue;
            const idx = y * W + x;
            if (pz >= depthBuf[idx]) {
              const o = idx * 3;
              // Softly blend edge onto surface for crispness
              colorBuf[o] = Math.round(colorBuf[o] * 0.22 + edgeR * 0.78);
              colorBuf[o + 1] = Math.round(colorBuf[o + 1] * 0.22 + edgeG * 0.78);
              colorBuf[o + 2] = Math.round(colorBuf[o + 2] * 0.22 + edgeB * 0.78);
            }
          }
        }
      }
    }
  }

  // 2x2 box-filter downsample to final RGBA
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < ss; dy++) {
        for (let dx = 0; dx < ss; dx++) {
          const o = ((y * ss + dy) * W + (x * ss + dx)) * 3;
          r += colorBuf[o];
          g += colorBuf[o + 1];
          b += colorBuf[o + 2];
        }
      }
      const outOff = (y * width + x) * 4;
      rgba[outOff] = Math.round(r / 4);
      rgba[outOff + 1] = Math.round(g / 4);
      rgba[outOff + 2] = Math.round(b / 4);
      rgba[outOff + 3] = 255;
    }
  }

  return encodePng(width, height, rgba);
}

// ─── FluidCAD Mesh Extraction Helpers ───────────────────────────────────────

async function renderAssemblyPng(server, entryFile, outName, viewOpts = {}) {
  const entryPath = resolve(EXAMPLES_DIR, entryFile);
  const rendered = await server.processFile(entryPath, true);
  if (!rendered || rendered.objectErrors.length > 0) {
    throw new Error(`Failed to render ${entryFile}: ${JSON.stringify(rendered?.objectErrors)}`);
  }

  const instances = server.getRenderedInstances();
  const stlByPartId = new Map();
  const meshes = [];

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    let localTris = stlByPartId.get(inst.partId);
    if (!localTris) {
      const partProps = server.getPartProperties(inst.partId);
      const stl = server.exportShapes(partProps.shapeIds, { format: 'stl', stl: { resolution: 'fine' } });
      if (!stl || 'reason' in stl) {
        throw new Error(`STL export failed for ${inst.name}: ${stl?.reason}`);
      }
      localTris = parseStl(stl.data);
      stlByPartId.set(inst.partId, localTris);
    }
    const color = PALETTE[i % PALETTE.length];
    meshes.push(transformTris(localTris, inst.position, inst.quaternion, color));
  }

  const png = renderMeshesToPng(meshes, viewOpts);
  const outPath = resolve(OUT_DIR, outName);
  writeFileSync(outPath, png);
  console.log(`Rendered ${outName} (${instances.length} instances)`);
}

async function renderPartFileSideBySidePng(server, entryFile, outName, spacing = 22, viewOpts = {}) {
  const entryPath = resolve(EXAMPLES_DIR, entryFile);
  const rendered = await server.processFile(entryPath, true);
  if (!rendered || rendered.objectErrors.length > 0) {
    throw new Error(`Failed to render ${entryFile}: ${JSON.stringify(rendered?.objectErrors)}`);
  }

  const partRows = rendered.result.filter((r) => r?.type === 'part' && !r.parentId);
  const meshes = [];
  let cursorX = 0;

  for (let i = 0; i < partRows.length; i++) {
    const partProps = server.getPartProperties(partRows[i].id);
    const stl = server.exportShapes(partProps.shapeIds, { format: 'stl', stl: { resolution: 'fine' } });
    if (!stl || 'reason' in stl) {
      throw new Error(`STL export failed for ${partRows[i].name}: ${stl?.reason}`);
    }
    const localTris = parseStl(stl.data);
    let minX = Infinity, maxX = -Infinity;
    for (const t of localTris) {
      for (const p of [t.a, t.b, t.c]) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
      }
    }
    const pos = { x: cursorX - minX, y: 0, z: 0 };
    const quat = { x: 0, y: 0, z: 0, w: 1 };
    meshes.push(transformTris(localTris, pos, quat, PALETTE[i % PALETTE.length]));
    cursorX += maxX - minX + spacing;
  }

  const png = renderMeshesToPng(meshes, viewOpts);
  const outPath = resolve(OUT_DIR, outName);
  writeFileSync(outPath, png);
  console.log(`Rendered ${outName} (${partRows.length} parts)`);
}

function addCardBackgroundToSvg(svg, maxDisplayWidthPx = 760) {
  const m = svg.match(/viewBox="([^"]+)"/);
  if (!m) return svg;
  const [vx, vy, vw, vh] = m[1].trim().split(/\s+/).map(Number);
  // Make the SVG scale nicely in GitHub READMEs while staying crisp in both light & dark modes.
  const displayW = Math.min(maxDisplayWidthPx, Math.round(vw * 3));
  const displayH = Math.round((displayW * vh) / vw);
  let out = svg.replace(
    /width="[^"]+"\s+height="[^"]+"/,
    `width="${displayW}" height="${displayH}"`,
  );
  const bg = `  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#ffffff" rx="${Math.max(1, vw * 0.01).toFixed(2)}"/>`;
  out = out.replace(/(<svg\b[^>]*>)/, `$1\n${bg}`);
  return out;
}

async function renderFlatSvgPreview(server, entryFile, outName, { pack = false, spacing = 3, strokeWidth = 0.6, margin = 6, maxWidth = 760 } = {}) {
  const absEntry = resolve(EXAMPLES_DIR, entryFile);
  await server.processFile(absEntry, true);
  const manifestOut = server.runOutput('flat-manifest', {
    format: 'json',
    args: { slabs: true },
    options: { files: 'svg' },
  });
  if (!manifestOut || !manifestOut.ok) {
    throw new Error(`Flat manifest export failed for ${entryFile}: ${manifestOut?.error ?? 'no active scene'}`);
  }
  const manifest = JSON.parse(String(manifestOut.files[0].data));
  const partSvgs = {};
  for (const part of manifest.parts) {
    const svgOut = server.runOutput('flat-pattern', {
      format: 'svg',
      args: { part: part.part, slabs: true },
      options: { bendLines: false },
    });
    if (!svgOut || !svgOut.ok) {
      throw new Error(`Flat SVG export failed for ${entryFile} (${part.part}): ${svgOut?.error ?? 'unknown error'}`);
    }
    partSvgs[part.file] = String(svgOut.files[0].data);
  }
  const result = processFlatManifest(manifest, partSvgs, { pack, spacing, strokeWidth, margin });
  const styled = addCardBackgroundToSvg(result.svg, maxWidth);
  const outPath = resolve(OUT_DIR, outName);
  writeFileSync(outPath, styled, 'utf8');
  console.log(`Rendered ${outName} (${result.panels.length} panels, pack=${pack})`);
}

// ─── Main ───────────────────────────────────────────────────────────────────

mkdirSync(OUT_DIR, { recursive: true });

const host = new LocalSceneHost(undefined, { linkEngine: false });
const server = new FluidCadServer(host);

try {
  await server.init(EXAMPLES_DIR);

  await renderPartFileSideBySidePng(server, 'basic-shapes.part.js', 'basic-shapes.png', 20, {
    width: 800,
    height: 460,
    azimuthDeg: -30,
    elevationDeg: 38,
  });

  await renderAssemblyPng(server, 'simple-tabs.assembly.js', 'simple-tabs.png', {
    width: 840,
    height: 480,
    azimuthDeg: -34,
    elevationDeg: 28,
  });

  await renderAssemblyPng(server, 'finger-joints.assembly.js', 'finger-joints.png', {
    width: 840,
    height: 480,
    azimuthDeg: -34,
    elevationDeg: 28,
  });

  await renderAssemblyPng(server, 'living-hinge.assembly.js', 'living-hinge.png', {
    width: 860,
    height: 440,
    azimuthDeg: -34,
    elevationDeg: 28,
  });

  await renderAssemblyPng(server, 'features.assembly.js', 'features.png', {
    width: 880,
    height: 460,
    azimuthDeg: -32,
    elevationDeg: 32,
  });

  await renderPartFileSideBySidePng(server, 'svg-cutouts.part.js', 'svg-cutouts.png', 20, {
    width: 820,
    height: 440,
    azimuthDeg: -26,
    elevationDeg: 40,
  });

  await renderAssemblyPng(server, 'stand.assembly.js', 'stand-3d.png', {
    width: 840,
    height: 540,
    azimuthDeg: -38,
    elevationDeg: 25,
  });

  // Render flat vs packed SVG previews for stand.assembly.js and packing.assembly.js
  await renderFlatSvgPreview(server, 'stand.assembly.js', 'stand-packed.svg', {
    pack: true,
    spacing: 3,
    strokeWidth: 0.9,
    margin: 8,
    maxWidth: 520,
  });

  await renderFlatSvgPreview(server, 'packing.assembly.js', 'packing-stacked.svg', {
    pack: false,
    spacing: 5,
    strokeWidth: 0.7,
    margin: 6,
    maxWidth: 320,
  });

  await renderFlatSvgPreview(server, 'packing.assembly.js', 'packing-nested.svg', {
    pack: true,
    spacing: 2,
    strokeWidth: 0.7,
    margin: 6,
    maxWidth: 460,
  });
} finally {
  server.closeCurrentFile();
  await host.server?.close();
}
