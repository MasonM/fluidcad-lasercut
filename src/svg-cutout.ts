import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { ISceneObject } from 'fluidcad/core';
import { cutRegionsWithHoles } from './geometry.js';
import { extractSvgContours, parseSvgDocument, resolveSvgDocumentFrame, type SvgPoint } from './svg.js';
import type { Point2D, SvgCutout, SvgCutoutOptions } from './types.js';

export interface SvgCutoutRegion {
  exterior: Point2D[];
  holes: Point2D[][];
}

interface RingMeta {
  points: Point2D[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function signedArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function pointSegmentDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) {
    const ex = p[0] - a[0];
    const ey = p[1] - a[1];
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  const ex = p[0] - px;
  const ey = p[1] - py;
  return ex * ex + ey * ey;
}

function rdpOpen(pts: readonly Point2D[], epsSq: number): Point2D[] {
  if (pts.length <= 2) return [...pts];
  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDistSq = -1;
  let maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointSegmentDistSq(pts[i], first, last);
    if (d > maxDistSq) {
      maxDistSq = d;
      maxIdx = i;
    }
  }
  if (maxDistSq > epsSq) {
    const left = rdpOpen(pts.slice(0, maxIdx + 1), epsSq);
    const right = rdpOpen(pts.slice(maxIdx), epsSq);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/** Simplify a closed 2D ring with Ramer-Douglas-Peucker chord tolerance `eps` (mm). */
function simplifyClosedRing(pts: readonly Point2D[], eps = 0.005): Point2D[] {
  if (pts.length <= 4) return [...pts];
  // Split at the two farthest vertices so closed-loop simplification stays symmetric and exact.
  let idxA = 0;
  let maxD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > maxD) {
      maxD = d;
      idxA = i;
    }
  }
  let idxB = 0;
  maxD = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[idxA][0]) ** 2 + (pts[i][1] - pts[idxA][1]) ** 2;
    if (d > maxD) {
      maxD = d;
      idxB = i;
    }
  }
  const lo = Math.min(idxA, idxB);
  const hi = Math.max(idxA, idxB);
  if (lo === hi) return [...pts];
  const epsSq = eps * eps;
  const arc1 = rdpOpen(pts.slice(lo, hi + 1), epsSq);
  const arc2 = rdpOpen([...pts.slice(hi), ...pts.slice(0, lo + 1)], epsSq);
  const simplified = [...arc1.slice(0, -1), ...arc2.slice(0, -1)];
  return simplified.length >= 3 ? simplified : [...pts];
}

function segmentsIntersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const ccw = (p: Point2D, q: Point2D, r: Point2D) =>
    (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = ccw(a1, a2, b1);
  const d2 = ccw(a1, a2, b2);
  const d3 = ccw(b1, b2, a1);
  const d4 = ccw(b1, b2, a2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function ringsCross(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const ba = ringBounds(a);
  const bb = ringBounds(b);
  if (ba.maxX < bb.minX || bb.maxX < ba.minX || ba.maxY < bb.minY || bb.maxY < ba.minY) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (segmentsIntersect(a1, a2, b[j], b[(j + 1) % b.length])) {
        return true;
      }
    }
  }
  return false;
}

function dedupeRing(pts: readonly Point2D[], eps = 1e-5): Point2D[] {
  const out: Point2D[] = [];
  for (const pt of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > eps) {
      out.push(pt);
    }
  }
  while (
    out.length > 1 &&
    Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= eps
  ) {
    out.pop();
  }
  return out;
}

function pointInPolygon(pt: Point2D, ring: readonly Point2D[]): boolean {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function ringBounds(pts: readonly Point2D[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function bboxContains(outer: RingMeta, inner: RingMeta, tol = 1e-4): boolean {
  return (
    outer.minX <= inner.minX + tol &&
    outer.minY <= inner.minY + tol &&
    outer.maxX >= inner.maxX - tol &&
    outer.maxY >= inner.maxY - tol
  );
}

function resolveSvgFilePath(file: string, searchDirs: readonly string[]): string {
  if (isAbsolute(file)) {
    if (!existsSync(file)) {
      throw new Error(`SVG cutout file not found: ${file}`);
    }
    return file;
  }

  const tried: string[] = [];
  for (const dir of searchDirs) {
    if (!dir) continue;
    const candidate = resolve(dir, file);
    if (tried.includes(candidate)) continue;
    tried.push(candidate);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `SVG cutout file "${file}" not found (searched: ${tried.join(', ') || process.cwd()}).`,
  );
}

export function readSvgSource(
  opts: Pick<SvgCutoutOptions, 'file' | 'svg'>,
  searchDirs: readonly string[],
): string {
  const hasFile = typeof opts.file === 'string' && opts.file.trim() !== '';
  const hasSvg = typeof opts.svg === 'string' && opts.svg.trim() !== '';

  if (hasFile === hasSvg) {
    throw new Error('SVG input requires exactly one of `file` or `svg`.');
  }
  return hasSvg
    ? opts.svg!
    : readFileSync(resolveSvgFilePath(opts.file!, [...searchDirs, process.cwd()]), 'utf8');
}

/**
 * Parse an SVG cutout (file path or inline SVG markup) into model-space 2D polygon regions
 * with even-odd hole nesting, ready for extrusion and subtraction.
 */
export function parseSvgCutoutPolygons(
  cutout: SvgCutout,
  searchDirs: readonly string[] = [process.cwd()],
): SvgCutoutRegion[] {
  const opts: SvgCutoutOptions = typeof cutout === 'string' ? { file: cutout } : cutout;
  const svgText = readSvgSource(opts, searchDirs);
  const x = opts.x ?? 0;
  const y = opts.y ?? 0;
  const scale = opts.scale ?? 1;
  const rotation = opts.rotation ?? 0;
  const dpi = opts.dpi ?? 96;

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`svgCutout x/y translation must be finite numbers, got (${x}, ${y}).`);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`svgCutout scale must be a positive number, got ${scale}.`);
  }
  if (!Number.isFinite(rotation)) {
    throw new Error(`svgCutout rotation must be a finite number, got ${rotation}.`);
  }
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new Error(`svgCutout dpi must be a positive number, got ${dpi}.`);
  }

  const { root } = parseSvgDocument(svgText);
  const frame = resolveSvgDocumentFrame(root, dpi);
  const rawContours: SvgPoint[][] = extractSvgContours(root, root);

  if (rawContours.length === 0) {
    throw new Error('SVG cutout contains no closed shapes.');
  }

  // Convert SVG user coordinates to mm, flip Y upward (matching OpenSCAD's import(center=false)),
  // then apply scale -> Z rotation -> (x, y) translation.
  const mmContours = rawContours.map((ring) =>
    ring.map((p) => ({
      x: (p.x - frame.vbX) * frame.scaleX,
      y: (p.y - frame.vbY) * frame.scaleY,
    })),
  );

  let topY = frame.docHeight;
  if (topY === null) {
    topY = -Infinity;
    for (const ring of mmContours) {
      for (const p of ring) {
        if (p.y > topY) topY = p.y;
      }
    }
  }

  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const rings: RingMeta[] = [];
  for (const ring of mmContours) {
    const transformed: Point2D[] = ring.map((p) => {
      const mx = p.x * scale;
      const my = (topY - p.y) * scale;
      return [
        mx * cos - my * sin + x,
        mx * sin + my * cos + y,
      ];
    });
    const clean = simplifyClosedRing(dedupeRing(transformed));
    if (clean.length < 3) continue;
    const area = Math.abs(signedArea(clean));
    if (area < 1e-5) continue;
    rings.push({ points: clean, area, ...ringBounds(clean) });
  }

  if (rings.length === 0) {
    throw new Error('SVG cutout contains no non-degenerate closed shapes.');
  }

  // Group nested rings using even-odd containment depth so donut/letter shapes keep inner islands.
  rings.sort((a, b) => b.area - a.area);
  const depths = new Array<number>(rings.length).fill(0);
  const regionByIndex = new Map<number, SvgCutoutRegion>();
  const regions: SvgCutoutRegion[] = [];

  for (let i = 0; i < rings.length; i++) {
    let parentIdx = -1;
    // Scan from smallest larger ring to largest so we attach to the immediate enclosing contour.
    for (let j = i - 1; j >= 0; j--) {
      if (rings[j].area <= rings[i].area) continue;
      if (!bboxContains(rings[j], rings[i])) continue;
      if (pointInPolygon(rings[i].points[0], rings[j].points)) {
        parentIdx = j;
        break;
      }
    }

    const depth = parentIdx === -1 ? 0 : depths[parentIdx] + 1;
    depths[i] = depth;

    if (depth % 2 === 0) {
      const region: SvgCutoutRegion = { exterior: rings[i].points, holes: [] };
      regionByIndex.set(i, region);
      regions.push(region);
    } else {
      regionByIndex.get(parentIdx)?.holes.push(rings[i].points);
    }
  }

  return regions;
}

/** Cut all regions of an SVG cutout cleanly through `target`, preserving nested islands. */
export function applySvgCutout(
  target: ISceneObject,
  cutout: SvgCutout,
  panelThickness: number,
  searchDirs: readonly string[] = [process.cwd()],
): ISceneObject {
  const regions = parseSvgCutoutPolygons(cutout, searchDirs);
  if (regions.length <= 1) {
    return cutRegionsWithHoles(target, regions, panelThickness);
  }

  // Group non-crossing regions into batches so disjoint contours (e.g. decorative rosettes)
  // cut in a single OCCT boolean instead of O(N) sequential booleans.
  const batches: SvgCutoutRegion[][] = [];
  for (const region of regions) {
    let placed = false;
    for (const batch of batches) {
      if (!batch.some((other) => ringsCross(region.exterior, other.exterior))) {
        batch.push(region);
        placed = true;
        break;
      }
    }
    if (!placed) {
      batches.push([region]);
    }
  }

  let body = target;
  for (const batch of batches) {
    body = cutRegionsWithHoles(body, batch, panelThickness);
  }
  return body;
}
