import { solve2d, type RectDemand2D, type TwoDAlgorithm } from '@0xdoublesharp/bin-packing-wasm/two-d/nodejs';
import type { Element as SvgElement, Svg } from '@svgdotjs/svg.js';
import {
  extractSvgContours,
  readSvgMetadata,
  writeSvgMetadata,
  type SvgPoint,
} from './svg.js';
import type { Bounds2D } from './types.js';

export const OFFSET_METADATA_ID = 'lasercut-panel-offsets';
export const MIN_PACK_SPACING = 1;
export const DEFAULT_PACK_SPACING = 2;
/** Extra margin fed to the nester to absorb floating-point error and rounding. */
const CLEARANCE_PAD = 0.01;

type PackerPoint2D = SvgPoint;

export interface NestItemInput {
  /** Local-frame 2D bounding box (before flipForCut). */
  bounds: Bounds2D;
  /** Local-frame CCW exterior polygon(s) in model XY (before flipForCut). */
  contour: PackerPoint2D[];
  /** Keep unrotated (0 deg) and reserve bounding rectangle (for named partId panels). */
  fixedOrientation: boolean;
  /** Reflect in local X before nesting. */
  flipForCut: boolean;
}

export interface NestedPlacement {
  /** Model-space X translation applied after rotation (and optional flip). */
  x: number;
  /** Model-space Y translation applied after rotation (and optional flip). */
  y: number;
  /** Counter-clockwise Z rotation in degrees. */
  rotationDegrees: number;
  /** Placed 2D bounding box in the normalized sheet frame. */
  placedBounds: Bounds2D;
}

export interface NestResult {
  placements: NestedPlacement[];
  sheetBounds: Bounds2D;
}

interface FlatPolygon {
  n: number;
  xs: Float64Array;
  ys: Float64Array;
  eMinX: Float64Array;
  eMaxX: Float64Array;
  eMinY: Float64Array;
  eMaxY: Float64Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
}

function signedArea(pts: readonly PackerPoint2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function dedupeRing(pts: readonly PackerPoint2D[]): PackerPoint2D[] {
  const out: PackerPoint2D[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) {
      out.push(p);
    }
  }
  while (
    out.length > 1 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-6
  ) {
    out.pop();
  }
  return out;
}

function ensureCCW(pts: readonly PackerPoint2D[]): PackerPoint2D[] {
  const clean = dedupeRing(pts);
  if (clean.length >= 3 && signedArea(clean) < 0) {
    clean.reverse();
  }
  return clean;
}

function boundsOfRing(pts: readonly PackerPoint2D[]): Bounds2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function rectRing(minX: number, minY: number, maxX: number, maxY: number): PackerPoint2D[] {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

function convexHullCCW(pts: readonly PackerPoint2D[]): PackerPoint2D[] {
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length <= 3) return ensureCCW(sorted);
  const cross = (o: PackerPoint2D, a: PackerPoint2D, b: PackerPoint2D) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: PackerPoint2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: PackerPoint2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Conservatively decimate a CCW convex polygon outward to at most `maxVerts`
 * vertices by collapsing the edge whose two adjacent lines intersect outside
 * the hull with minimum added triangle area. The result strictly encloses the
 * input hull.
 */
function decimateConvexHullOutward(hull: readonly PackerPoint2D[], maxVerts: number): PackerPoint2D[] {
  const pts = hull.slice();
  while (pts.length > maxVerts) {
    const n = pts.length;
    let bestIdx = -1;
    let bestArea = Infinity;
    let bestPt: PackerPoint2D | null = null;
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      const d1x = p1.x - p0.x;
      const d1y = p1.y - p0.y;
      const d2x = p2.x - p3.x;
      const d2y = p2.y - p3.y;
      const det = d1x * -d2y - d1y * -d2x;
      if (Math.abs(det) < 1e-9) continue;
      const rx = p2.x - p1.x;
      const ry = p2.y - p1.y;
      const t = (rx * -d2y - ry * -d2x) / det;
      const u = (d1x * ry - d1y * rx) / det;
      if (t <= 0 || u <= 0) continue;
      const ix = p1.x + t * d1x;
      const iy = p1.y + t * d1y;
      const triArea = Math.abs((ix - p1.x) * (p2.y - p1.y) - (iy - p1.y) * (p2.x - p1.x)) / 2;
      if (triArea < bestArea) {
        bestArea = triArea;
        bestIdx = i;
        bestPt = { x: ix, y: iy };
      }
    }
    if (bestIdx === -1 || !bestPt) break;
    const nextIdx = (bestIdx + 1) % n;
    if (nextIdx === 0) {
      pts[bestIdx] = bestPt;
      pts.shift();
    } else {
      pts.splice(bestIdx, 2, bestPt);
    }
  }
  return pts;
}

/**
 * Conservatively simplify a high-vertex polygon strictly outward before exact
 * polygon nesting so finger-joint notches and densely tessellated arcs stay
 * fast while concave shapes (like L-brackets and cranked keys) retain their
 * exact interlocking outline.
 */
function simplifyForPolygonNesting(ring: readonly PackerPoint2D[]): PackerPoint2D[] {
  if (ring.length <= 16) return ring.slice();
  const polyArea = Math.abs(signedArea(ring));
  const box = boundsOfRing(ring);
  const boxArea = (box.maxX - box.minX) * (box.maxY - box.minY);
  if (boxArea > 0 && polyArea / boxArea >= 0.85) {
    return rectRing(box.minX, box.minY, box.maxX, box.maxY);
  }
  const hull = convexHullCCW(ring);
  const hullArea = Math.abs(signedArea(hull));
  if (hullArea <= polyArea * 1.25 || (hull.length > 24 && hullArea <= boxArea * 0.9)) {
    const compact = hull.length > 12 ? decimateConvexHullOutward(hull, 12) : hull;
    if (compact.length < ring.length) {
      return compact;
    }
  }
  return ring.slice();
}

function normalizeDegrees(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  const snapped = Math.round(d / 90) * 90;
  if (Math.abs(d - snapped) < 1e-6) {
    d = snapped % 360;
  }
  return Object.is(d, -0) ? 0 : d;
}

function transformRing(
  pts: readonly PackerPoint2D[],
  x: number,
  y: number,
  rotationDegrees: number,
): PackerPoint2D[] {
  if (rotationDegrees === 0) {
    return pts.map((p) => ({ x: p.x + x, y: p.y + y }));
  }
  const rad = (rotationDegrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return pts.map((p) => ({
    x: p.x * c - p.y * s + x,
    y: p.x * s + p.y * c + y,
  }));
}

/**
 * Find the CCW rotation angle (degrees) that aligns a polygon's Minimum-Area
 * Bounding Rectangle (MABR) with the X axis (width >= height). Preserves `0`
 * when the polygon is already within 0.5% of its MABR area so axis-aligned
 * rectangles stay at exact multiples of 90 degrees.
 */
function minimumAreaRotationDegrees(pts: readonly PackerPoint2D[]): number {
  const hull = convexHullCCW(pts);
  if (hull.length < 3) return 0;

  const rawBox = boundsOfRing(hull);
  const rawArea = (rawBox.maxX - rawBox.minX) * (rawBox.maxY - rawBox.minY);
  let bestArea = rawArea;
  let bestDeg = 0;

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const edgeDeg = (-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const rotated = transformRing(hull, 0, 0, edgeDeg);
    const box = boundsOfRing(rotated);
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    const area = w * h;
    if (area < bestArea * (1 - 1e-6)) {
      bestArea = area;
      bestDeg = w >= h ? edgeDeg : edgeDeg + 90;
    }
  }

  // Keep 0° if the axis-aligned orientation is already practically optimal.
  if (bestArea >= rawArea * 0.995) {
    return 0;
  }
  return normalizeDegrees(bestDeg);
}

function buildFlatPolygon(pts: readonly PackerPoint2D[]): FlatPolygon {
  const n = pts.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const eMinX = new Float64Array(n);
  const eMaxX = new Float64Array(n);
  const eMinY = new Float64Array(n);
  const eMaxY = new Float64Array(n);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i].x;
    const y = pts[i].y;
    xs[i] = x;
    ys[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    eMinX[i] = xs[i] < xs[j] ? xs[i] : xs[j];
    eMaxX[i] = xs[i] > xs[j] ? xs[i] : xs[j];
    eMinY[i] = ys[i] < ys[j] ? ys[i] : ys[j];
    eMaxY[i] = ys[i] > ys[j] ? ys[i] : ys[j];
  }
  return { n, xs, ys, eMinX, eMaxX, eMinY, eMaxY, minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function pointInFlatPolygon(px: number, py: number, poly: FlatPolygon): boolean {
  let inside = false;
  const { n, xs, ys } = poly;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ys[i];
    const yj = ys[j];
    if (yi > py !== yj > py && px < ((xs[j] - xs[i]) * (py - yi)) / (yj - yi) + xs[i]) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Exact separation predicate: returns true if polygon `A` translated by `(dxA, dyA)`
 * overlaps or comes strictly closer than `gap` to placed polygon `B`.
 */
function polygonsTooClose(
  A: FlatPolygon,
  dxA: number,
  dyA: number,
  B: FlatPolygon,
  gapSq: number,
  gap: number,
): boolean {
  if (
    A.maxX + dxA + gap <= B.minX ||
    B.maxX + gap <= A.minX + dxA ||
    A.maxY + dyA + gap <= B.minY ||
    B.maxY + gap <= A.minY + dyA
  ) {
    return false;
  }

  const nA = A.n;
  const nB = B.n;
  const aXs = A.xs;
  const aYs = A.ys;
  const bXs = B.xs;
  const bYs = B.ys;
  const aMinX = A.eMinX;
  const aMaxX = A.eMaxX;
  const aMinY = A.eMinY;
  const aMaxY = A.eMaxY;
  const bMinX = B.eMinX;
  const bMaxX = B.eMaxX;
  const bMinY = B.eMinY;
  const bMaxY = B.eMaxY;

  for (let i = 0; i < nA; i++) {
    const aeMinX = aMinX[i] + dxA - gap;
    const aeMaxX = aMaxX[i] + dxA + gap;
    const aeMinY = aMinY[i] + dyA - gap;
    const aeMaxY = aMaxY[i] + dyA + gap;
    const a1x = aXs[i] + dxA;
    const a1y = aYs[i] + dyA;
    const i2 = i + 1 === nA ? 0 : i + 1;
    const a2x = aXs[i2] + dxA;
    const a2y = aYs[i2] + dyA;
    const adx = a2x - a1x;
    const ady = a2y - a1y;
    const aLenSq = adx * adx + ady * ady;

    for (let j = 0; j < nB; j++) {
      if (aeMaxX < bMinX[j] || bMaxX[j] < aeMinX || aeMaxY < bMinY[j] || bMaxY[j] < aeMinY) {
        continue;
      }
      const b1x = bXs[j];
      const b1y = bYs[j];
      const j2 = j + 1 === nB ? 0 : j + 1;
      const b2x = bXs[j2];
      const b2y = bYs[j2];
      const bdx = b2x - b1x;
      const bdy = b2y - b1y;

      // Proper segment intersection check
      const d1 = adx * (b1y - a1y) - ady * (b1x - a1x);
      const d2 = adx * (b2y - a1y) - ady * (b2x - a1x);
      if ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) {
        const d3 = bdx * (a1y - b1y) - bdy * (a1x - b1x);
        const d4 = bdx * (a2y - b1y) - bdy * (a2x - b1x);
        if ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)) {
          return true;
        }
      }

      // Distance from vertex a1 to segment B
      const bLenSq = bdx * bdx + bdy * bdy;
      let tb = bLenSq > 0 ? ((a1x - b1x) * bdx + (a1y - b1y) * bdy) / bLenSq : 0;
      if (tb < 0) tb = 0;
      else if (tb > 1) tb = 1;
      const dx1 = b1x + tb * bdx - a1x;
      const dy1 = b1y + tb * bdy - a1y;
      if (dx1 * dx1 + dy1 * dy1 < gapSq) {
        return true;
      }

      // Distance from vertex b1 to segment A
      let ta = aLenSq > 0 ? ((b1x - a1x) * adx + (b1y - a1y) * ady) / aLenSq : 0;
      if (ta < 0) ta = 0;
      else if (ta > 1) ta = 1;
      const dx2 = a1x + ta * adx - b1x;
      const dy2 = a1y + ta * ady - b1y;
      if (dx2 * dx2 + dy2 * dy2 < gapSq) {
        return true;
      }
    }
  }

  if (pointInFlatPolygon(aXs[0] + dxA, aYs[0] + dyA, B)) return true;
  if (pointInFlatPolygon(bXs[0] - dxA, bYs[0] - dyA, A)) return true;
  return false;
}

/**
 * Extract the largest closed exterior polygon from one or more SVG elements (such as
 * FluidCAD's `#OUTER` / `#visible` layer `<g>`) in part-local model XY coordinates,
 * given the part's local origin `(0, 0)` in SVG page coordinates (`x_local = sx - ox`,
 * `y_local = oy - sy`).
 */
export function extractExteriorPolygonFromElement(
  scope: SvgElement | readonly SvgElement[],
  root: Svg,
  origin: { x: number; y: number },
  fallbackBounds: Bounds2D,
): PackerPoint2D[] {
  const fallback = rectRing(
    fallbackBounds.minX,
    fallbackBounds.minY,
    fallbackBounds.maxX,
    fallbackBounds.maxY,
  );
  const scopes = Array.isArray(scope) ? scope : [scope];
  const svgRings = scopes.flatMap((el) => extractSvgContours(el, root));

  let best: PackerPoint2D[] | null = null;
  let bestArea = 0;
  for (const ring of svgRings) {
    const modelRing = ensureCCW(ring.map((p) => ({ x: p.x - origin.x, y: origin.y - p.y })));
    if (modelRing.length < 3) continue;
    const area = Math.abs(signedArea(modelRing));
    if (area > bestArea) {
      bestArea = area;
      best = modelRing;
    }
  }

  return best ?? fallback;
}

/** Deterministic shelf-pack fallback over 2D bounding boxes (guarantees a feasible layout). */
function shelfPack(
  alignedContours: readonly PackerPoint2D[][],
  rawContours: readonly PackerPoint2D[][],
  preRotations: readonly number[],
  spacing: number,
): NestedPlacement[] {
  const boxes = alignedContours.map(boundsOfRing);
  const sizes = boxes.map((b) => ({ w: b.maxX - b.minX, h: b.maxY - b.minY }));
  const order = sizes.map((_, idx) => idx).sort((a, b) => sizes[b].h - sizes[a].h);

  const totalArea = sizes.reduce((acc, s) => acc + (s.w + spacing) * (s.h + spacing), 0);
  const maxW = Math.max(...sizes.map((s) => s.w));
  const targetWidth = Math.max(maxW, Math.sqrt(totalArea) * 1.1);

  const placements: NestedPlacement[] = new Array(alignedContours.length);
  let x = 0;
  let y = 0;
  let shelfH = 0;

  for (const idx of order) {
    const { w, h } = sizes[idx];
    const box = boxes[idx];
    if (x > 0 && x + w > targetWidth) {
      y += shelfH + spacing;
      x = 0;
      shelfH = 0;
    }
    const tx = x - box.minX;
    const ty = y - box.minY;
    const rot = preRotations[idx];
    placements[idx] = {
      x: tx,
      y: ty,
      rotationDegrees: rot,
      placedBounds: boundsOfRing(transformRing(rawContours[idx], tx, ty, rot)),
    };
    x += w + spacing;
    shelfH = Math.max(shelfH, h);
  }

  return placements;
}

function sheetBoundsOf(placements: readonly NestedPlacement[]): Bounds2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of placements) {
    if (p.placedBounds.minX < minX) minX = p.placedBounds.minX;
    if (p.placedBounds.minY < minY) minY = p.placedBounds.minY;
    if (p.placedBounds.maxX > maxX) maxX = p.placedBounds.maxX;
    if (p.placedBounds.maxY > maxY) maxY = p.placedBounds.maxY;
  }
  return { minX, minY, maxX, maxY };
}

function normalizePlacements(placements: readonly NestedPlacement[]): NestResult {
  const raw = sheetBoundsOf(placements);
  const normalized = placements.map((p) => ({
    x: p.x - raw.minX,
    y: p.y - raw.minY,
    rotationDegrees: p.rotationDegrees,
    placedBounds: {
      minX: p.placedBounds.minX - raw.minX,
      minY: p.placedBounds.minY - raw.minY,
      maxX: p.placedBounds.maxX - raw.minX,
      maxY: p.placedBounds.maxY - raw.minY,
    },
  }));
  return {
    placements: normalized,
    sheetBounds: {
      minX: 0,
      minY: 0,
      maxX: raw.maxX - raw.minX,
      maxY: raw.maxY - raw.minY,
    },
  };
}

function sheetAreaScore(result: NestResult, spacing: number): number {
  return (
    (result.sheetBounds.maxX - result.sheetBounds.minX + spacing) *
    (result.sheetBounds.maxY - result.sheetBounds.minY + spacing)
  );
}

/**
 * Pack MABR-aligned panel bounding boxes using `@0xdoublesharp/bin-packing-wasm`'s
 * 2D MaxRects/Skyline solver across several aspect ratios.
 */
function rectPack2D(
  alignedContours: readonly PackerPoint2D[][],
  rawContours: readonly PackerPoint2D[][],
  preRotations: readonly number[],
  items: readonly NestItemInput[],
  spacing: number,
  gap: number,
): NestResult | null {
  const boxes = alignedContours.map(boundsOfRing);
  const sizes = boxes.map((b) => ({ w: b.maxX - b.minX, h: b.maxY - b.minY }));

  const totalArea = sizes.reduce((acc, s) => acc + (s.w + gap) * (s.h + gap), 0);
  const side = Math.sqrt(totalArea);
  const maxDim = Math.max(...sizes.map((s) => Math.max(s.w, s.h)));
  const sumDim = sizes.reduce((acc, s) => acc + Math.max(s.w, s.h) + gap, 0);

  const maxExtent = Math.max(sumDim * 2, side * 3 + maxDim);
  const scale = maxExtent * 100 <= 2_000_000_000 ? 100 : maxExtent * 10 <= 2_000_000_000 ? 10 : 1;
  const kerf = Math.ceil(gap * scale);

  const demands: RectDemand2D[] = sizes.map((s, idx) => ({
    name: String(idx),
    width: Math.max(1, Math.ceil(s.w * scale)),
    height: Math.max(1, Math.ceil(s.h * scale)),
    quantity: 1,
    can_rotate: !items[idx].fixedOrientation,
  }));

  const algorithms: readonly TwoDAlgorithm[] = [
    'max_rects_best_short_side_fit',
    'max_rects_bottom_left',
    'skyline_min_waste',
  ];
  const widthFactors = [0.55, 0.7, 0.85, 1.0, 1.15, 1.35, 1.6];

  let best: NestResult | null = null;
  let bestScore = Infinity;

  for (const factor of widthFactors) {
    const swMm = Math.max(
      ...sizes.map((s, i) => (items[i].fixedOrientation ? s.w : Math.min(s.w, s.h))),
      side * factor,
    );
    const shMm = Math.max(maxDim, (totalArea / Math.max(1, swMm)) * 2.5 + maxDim);
    const sw = Math.ceil((swMm + gap) * scale);
    const sh = Math.ceil((shMm + gap) * scale);

    for (const algorithm of algorithms) {
      try {
        const sol = solve2d(
          { sheets: [{ name: 'sheet', width: sw, height: sh, kerf, quantity: 1 }], demands },
          { algorithm },
        );
        if (sol.unplaced.length > 0 || sol.layouts.length !== 1) {
          continue;
        }
        const placed = sol.layouts[0].placements;
        if (placed.length !== items.length) {
          continue;
        }

        const byIndex = new Array<NestedPlacement>(items.length);
        let valid = true;
        for (const p of placed) {
          const idx = Number(p.name);
          if (!Number.isInteger(idx) || idx < 0 || idx >= items.length || byIndex[idx] !== undefined) {
            valid = false;
            break;
          }
          if (items[idx].fixedOrientation && p.rotated) {
            valid = false;
            break;
          }
          const px = p.x / scale;
          const py = p.y / scale;
          const box = boxes[idx];
          const packRot = p.rotated ? 90 : 0;
          const tx = p.rotated ? px + box.maxY : px - box.minX;
          const ty = p.rotated ? py - box.minX : py - box.minY;
          const totalRot = items[idx].fixedOrientation
            ? 0
            : normalizeDegrees(packRot + preRotations[idx]);
          byIndex[idx] = {
            x: tx,
            y: ty,
            rotationDegrees: totalRot,
            placedBounds: boundsOfRing(transformRing(rawContours[idx], tx, ty, totalRot)),
          };
        }

        if (!valid) {
          continue;
        }
        const candidate = normalizePlacements(byIndex);
        const score = sheetAreaScore(candidate, spacing);
        if (score < bestScore) {
          best = candidate;
          bestScore = score;
        }
      } catch {
        // Ignore individual algorithm/aspect failures; other candidates or shelfPack will succeed.
      }
    }
  }

  return best;
}

interface StripItemVariant {
  rot: number;
  poly: FlatPolygon;
  /** Offset subtracted from rotated aligned polygon so its minX/minY sit at (0, 0). */
  offsetX: number;
  offsetY: number;
}

interface StripItem {
  fixed: boolean;
  area: number;
  maxDim: number;
  variants: StripItemVariant[];
}

/**
 * Exact-clearance bottom-left polygon strip nester. Places MABR-aligned polygons
 * one by one in a fixed-height strip, testing 0°/90°/180°/270° (0° only for
 * fixed-orientation parts) and sliding each part tightly left against true
 * concave polygon boundaries with guaranteed minimum separation `gap`.
 */
function polygonStripPack(
  alignedContours: readonly PackerPoint2D[][],
  rawContours: readonly PackerPoint2D[][],
  preRotations: readonly number[],
  items: readonly NestItemInput[],
  spacing: number,
  gap: number,
  initialBestArea: number,
): NestResult | null {
  const stripItems: StripItem[] = alignedContours.map((contour, idx) => {
    const fixed = items[idx].fixedOrientation;
    const simplified = fixed ? contour : simplifyForPolygonNesting(contour);
    const rots = fixed ? [0] : [0, 90, 180, 270];
    const variants: StripItemVariant[] = rots.map((rot) => {
      const rp = transformRing(simplified, 0, 0, rot);
      const rb = boundsOfRing(rp);
      const shifted = rp.map((p) => ({ x: p.x - rb.minX, y: p.y - rb.minY }));
      return {
        rot,
        poly: buildFlatPolygon(shifted),
        offsetX: rb.minX,
        offsetY: rb.minY,
      };
    });
    const b0 = variants[0].poly;
    return {
      fixed,
      area: Math.abs(signedArea(simplified)),
      maxDim: Math.max(b0.w, b0.h),
      variants,
    };
  });

  const totalPolyArea = stripItems.reduce((acc, it) => acc + it.area, 0);
  const minReqH = Math.max(
    ...stripItems.map((it) => (it.fixed ? it.variants[0].poly.h : Math.min(it.variants[0].poly.w, it.variants[0].poly.h))),
  );
  const maxLong = Math.max(...stripItems.map((it) => it.maxDim));
  const targetSide = Math.sqrt(Math.max(1, totalPolyArea) * 2.0);

  const heightSet = new Set<number>();
  for (const rawH of [
    minReqH + 0.5,
    maxLong + 0.5,
    maxLong * 1.15,
    targetSide * 0.65,
    targetSide * 0.85,
    targetSide * 1.05,
    targetSide * 1.3,
    targetSide * 1.65,
  ]) {
    const h = Math.ceil(rawH);
    if (h >= minReqH) {
      heightSet.add(h);
    }
  }
  const stripHeights = [...heightSet].sort((a, b) => a - b);

  const orders: number[][] = [
    stripItems.map((_, i) => i).sort((a, b) => stripItems[b].area - stripItems[a].area),
    stripItems.map((_, i) => i).sort((a, b) => stripItems[b].maxDim - stripItems[a].maxDim),
    stripItems.map((_, i) => i),
  ];

  const gapSq = gap * gap;
  let best: NestResult | null = null;
  let bestArea = initialBestArea;

  for (const order of orders) {
    for (const stripH of stripHeights) {
      const placed: Array<{
        idx: number;
        x: number;
        y: number;
        variant: StripItemVariant;
        poly: FlatPolygon;
      }> = [];
      let usedW = 0;
      let usedH = 0;
      let aborted = false;

      for (const idx of order) {
        const it = stripItems[idx];
        let bestCand: {
          score: number;
          endX: number;
          x: number;
          y: number;
          variant: StripItemVariant;
        } | null = null;

        for (const variant of it.variants) {
          const A = variant.poly;
          if (A.h > stripH + 1e-6) continue;
          const maxY = Math.max(0, stripH - A.h);

          const yMap = new Map<number, number>();
          const addY = (y: number) => {
            const cy = Math.max(0, Math.min(maxY, y));
            const key = Math.round(cy);
            if (!yMap.has(key)) yMap.set(key, cy);
          };
          addY(0);
          addY(maxY);
          const yStep = Math.max(4, maxY / 12);
          for (let y = yStep; y < maxY; y += yStep) addY(y);
          for (const pl of placed) {
            addY(pl.poly.maxY + gap);
            addY(pl.poly.minY - gap - A.h);
            addY(pl.poly.minY);
          }

          for (const y of yMap.values()) {
            const blockers: typeof placed = [];
            for (const pl of placed) {
              if (!(y + A.h + gap <= pl.poly.minY || pl.poly.maxY + gap <= y)) {
                blockers.push(pl);
              }
            }
            blockers.sort((a, b) => a.poly.minX - b.poly.minX);

            let x = 0;
            let safety = 0;
            let pruned = false;
            while (safety++ < 256) {
              let hit: (typeof placed)[number] | null = null;
              for (const pl of blockers) {
                if (pl.poly.maxX + gap <= x) continue;
                if (pl.poly.minX >= x + A.w + gap) break;
                if (polygonsTooClose(A, x, y, pl.poly, gapSq, gap)) {
                  hit = pl;
                  break;
                }
              }
              if (!hit) break;

              let lo = x;
              let hi = hit.poly.maxX + gap;
              const iters = Math.max(6, Math.min(11, Math.ceil(Math.log2(Math.max(1, (hi - lo) / 0.05)))));
              for (let k = 0; k < iters; k++) {
                const mid = (lo + hi) * 0.5;
                if (polygonsTooClose(A, mid, y, hit.poly, gapSq, gap)) {
                  lo = mid;
                } else {
                  hi = mid;
                }
              }
              x = hi;

              const candW = Math.max(usedW, x + A.w);
              const candH = Math.max(usedH, y + A.h);
              if ((candW + spacing) * (candH + spacing) >= bestArea) {
                pruned = true;
                break;
              }
              if (bestCand && candW > Math.max(usedW, bestCand.endX) + 1e-6) {
                pruned = true;
                break;
              }
            }

            if (pruned || safety >= 256) continue;
            const endX = x + A.w;
            const score = Math.max(usedW, endX) * 10000 + endX * 10 + y * 0.01;
            if (!bestCand || score < bestCand.score) {
              bestCand = { score, endX, x, y, variant };
            }
          }
        }

        if (!bestCand) {
          aborted = true;
          break;
        }

        const shiftedPts: PackerPoint2D[] = new Array(bestCand.variant.poly.n);
        for (let i = 0; i < bestCand.variant.poly.n; i++) {
          shiftedPts[i] = {
            x: bestCand.variant.poly.xs[i] + bestCand.x,
            y: bestCand.variant.poly.ys[i] + bestCand.y,
          };
        }
        const placedPoly = buildFlatPolygon(shiftedPts);
        placed.push({
          idx,
          x: bestCand.x,
          y: bestCand.y,
          variant: bestCand.variant,
          poly: placedPoly,
        });
        usedW = Math.max(usedW, placedPoly.maxX);
        usedH = Math.max(usedH, placedPoly.maxY);
        if ((usedW + spacing) * (usedH + spacing) >= bestArea) {
          aborted = true;
          break;
        }
      }

      if (aborted || placed.length !== items.length) continue;

      const byIndex = new Array<NestedPlacement>(items.length);
      for (const pl of placed) {
        const tx = pl.x - pl.variant.offsetX;
        const ty = pl.y - pl.variant.offsetY;
        const totalRot = items[pl.idx].fixedOrientation
          ? 0
          : normalizeDegrees(pl.variant.rot + preRotations[pl.idx]);
        byIndex[pl.idx] = {
          x: tx,
          y: ty,
          rotationDegrees: totalRot,
          placedBounds: boundsOfRing(transformRing(rawContours[pl.idx], tx, ty, totalRot)),
        };
      }
      const candidate = normalizePlacements(byIndex);
      const area = sheetAreaScore(candidate, spacing);
      if (area < bestArea) {
        best = candidate;
        bestArea = area;
      }
    }
  }

  return best;
}

/**
 * Nest 2D panels tightly by pre-aligning unnamed panels to their Minimum-Area
 * Bounding Rectangle (MABR) and combining 2D MaxRects/Skyline packing with
 * exact-clearance bottom-left polygon nesting for concave interlocking, while
 * guaranteeing fixed orientation + reserved bounding boxes for named (`partId`)
 * panels.
 */
export function nestPanels(items: readonly NestItemInput[], spacing = DEFAULT_PACK_SPACING): NestResult {
  if (!Number.isFinite(spacing) || spacing < MIN_PACK_SPACING) {
    throw new Error(`Pack spacing must be at least ${MIN_PACK_SPACING} mm, got ${spacing}.`);
  }
  if (items.length === 0) {
    throw new Error('Cannot pack an empty list of panels.');
  }

  const rawContours = items.map((item) => {
    let ring: PackerPoint2D[];
    if (item.fixedOrientation) {
      // Reserve full bounding rectangle for named panels so artwork notches are not invaded.
      const minX = item.flipForCut ? -item.bounds.maxX : item.bounds.minX;
      const maxX = item.flipForCut ? -item.bounds.minX : item.bounds.maxX;
      ring = rectRing(minX, item.bounds.minY, maxX, item.bounds.maxY);
    } else {
      ring = item.flipForCut
        ? item.contour.map((p) => ({ x: -p.x, y: p.y }))
        : item.contour.map((p) => ({ x: p.x, y: p.y }));
    }
    return ensureCCW(ring);
  });

  const preRotations = items.map((item, idx) =>
    item.fixedOrientation ? 0 : minimumAreaRotationDegrees(rawContours[idx]),
  );
  const alignedContours = rawContours.map((ring, idx) =>
    preRotations[idx] === 0 ? ring : transformRing(ring, 0, 0, preRotations[idx]),
  );

  const gap = spacing + CLEARANCE_PAD;
  let best = normalizePlacements(shelfPack(alignedContours, rawContours, preRotations, gap));
  if (items.length === 1) {
    return best;
  }

  let bestArea = sheetAreaScore(best, spacing);

  const rectCandidate = rectPack2D(alignedContours, rawContours, preRotations, items, spacing, gap);
  if (rectCandidate) {
    const rectArea = sheetAreaScore(rectCandidate, spacing);
    if (rectArea < bestArea) {
      best = rectCandidate;
      bestArea = rectArea;
    }
  }

  const hasIrregularUnnamed = alignedContours.some((ring, idx) => {
    if (items[idx].fixedOrientation) return false;
    const box = boundsOfRing(ring);
    const boxArea = (box.maxX - box.minX) * (box.maxY - box.minY);
    return boxArea > 0 && Math.abs(signedArea(ring)) < boxArea * 0.96;
  });

  if (hasIrregularUnnamed) {
    const polyCandidate = polygonStripPack(
      alignedContours,
      rawContours,
      preRotations,
      items,
      spacing,
      gap,
      bestArea,
    );
    if (polyCandidate) {
      const polyArea = sheetAreaScore(polyCandidate, spacing);
      if (polyArea < bestArea) {
        best = polyCandidate;
        bestArea = polyArea;
      }
    }
  }

  return best;
}

/**
 * Exact 2D axis-aligned bounding box of a panel after optional `flipForCut` (local-X reflection),
 * CCW Z rotation by `rotationDegrees`, and translation `(x, y)`.
 * Exact for all multiples of 90 degrees (including curved/circular outlines).
 */
export function exactPlacedBounds2D(
  bounds: Bounds2D,
  flipForCut: boolean,
  x: number,
  y: number,
  rotationDegrees: number,
): Bounds2D {
  const bMinX = flipForCut ? -bounds.maxX : bounds.minX;
  const bMaxX = flipForCut ? -bounds.minX : bounds.maxX;
  const bMinY = bounds.minY;
  const bMaxY = bounds.maxY;

  const snapped = Math.round(rotationDegrees);
  if (Math.abs(rotationDegrees - snapped) < 1e-6) {
    const rot = ((snapped % 360) + 360) % 360;
    if (rot === 0) {
      return { minX: bMinX + x, maxX: bMaxX + x, minY: bMinY + y, maxY: bMaxY + y };
    }
    if (rot === 90) {
      return { minX: -bMaxY + x, maxX: -bMinY + x, minY: bMinX + y, maxY: bMaxX + y };
    }
    if (rot === 180) {
      return { minX: -bMaxX + x, maxX: -bMinX + x, minY: -bMaxY + y, maxY: -bMinY + y };
    }
    if (rot === 270) {
      return { minX: bMinY + x, maxX: bMaxY + x, minY: -bMaxX + y, maxY: -bMinX + y };
    }
  }

  return boundsOfRing(transformRing(rectRing(bMinX, bMinY, bMaxX, bMaxY), x, y, rotationDegrees));
}

export function roundOffset(value: number): number {
  const rounded = Math.round(value * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Embed `<metadata id="lasercut-panel-offsets">` into an SVG document using the SVG DOM. */
export function injectPanelOffsets(
  svg: string,
  offsets: Record<string, [number, number]>,
): string {
  const keys = Object.keys(offsets).sort();
  if (keys.length === 0) {
    return svg;
  }
  const sorted: Record<string, [number, number]> = {};
  for (const k of keys) {
    sorted[k] = [roundOffset(offsets[k][0]), roundOffset(offsets[k][1])];
  }
  return writeSvgMetadata(svg, OFFSET_METADATA_ID, JSON.stringify(sorted));
}

/** Read panel translation offsets from `<metadata id="lasercut-panel-offsets">` in an SVG document. */
export function readPanelOffsets(svg: string): Record<string, [number, number]> {
  const raw = readSvgMetadata(svg, OFFSET_METADATA_ID);
  if (!raw || !raw.trim()) {
    return {};
  }
  return JSON.parse(raw) as Record<string, [number, number]>;
}
