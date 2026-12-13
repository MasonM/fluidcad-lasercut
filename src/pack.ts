import {
  solveIrregular,
  type IrregularDemand,
  type Point2D as PackerPoint2D,
} from '@0xdoublesharp/bin-packing-wasm/irregular/nodejs';
import { solve2d, type RectDemand2D, type TwoDAlgorithm } from '@0xdoublesharp/bin-packing-wasm/two-d/nodejs';
import type { Element as SvgElement, Svg } from '@svgdotjs/svg.js';
import {
  extractSvgContours,
  parseSvgDocument,
  readSvgMetadata,
  writeSvgMetadata,
} from './svg.js';

export const OFFSET_METADATA_ID = 'lasercut-panel-offsets';
export const MIN_PACK_SPACING = 1;
export const DEFAULT_PACK_SPACING = 2;
/** Extra margin fed to the nester to absorb solver floating-point error and rounding. */
const CLEARANCE_PAD = 0.01;

export interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Bounds3D extends Bounds2D {
  minZ: number;
  maxZ: number;
}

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
      // Rays: p0 -> p1 (dir d1) and p3 -> p2 (dir d2 = p2 - p3)
      const d1x = p1.x - p0.x;
      const d1y = p1.y - p0.y;
      const d2x = p2.x - p3.x;
      const d2y = p2.y - p3.y;
      // Solve p1 + t*d1 = p2 + u*d2 => t*d1 - u*d2 = p2 - p1
      const det = d1x * -d2y - d1y * -d2x;
      if (Math.abs(det) < 1e-9) continue;
      const rx = p2.x - p1.x;
      const ry = p2.y - p1.y;
      const t = (rx * -d2y - ry * -d2x) / det;
      const u = (d1x * ry - d1y * rx) / det;
      if (t <= 0 || u <= 0) continue;
      const ix = p1.x + t * d1x;
      const iy = p1.y + t * d1y;
      // Area of added outer triangle (p1, I, p2)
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
 * Conservatively simplify a high-vertex polygon strictly outward before NFP
 * nesting so finger-joint notches and densely tessellated arcs don't cause
 * quadratic blowup in `solveIrregular`. Genuinely concave shapes (like L-shaped
 * keys) keep their exact outline so they still interlock tightly.
 */
function simplifyForIrregularNesting(ring: readonly PackerPoint2D[]): PackerPoint2D[] {
  if (ring.length <= 16) return ring.slice();
  const polyArea = Math.abs(signedArea(ring));
  const box = boundsOfRing(ring);
  const boxArea = (box.maxX - box.minX) * (box.maxY - box.minY);
  if (boxArea > 0 && polyArea / boxArea >= 0.85) {
    return rectRing(box.minX, box.minY, box.maxX, box.maxY);
  }
  const hull = convexHullCCW(ring);
  const hullArea = Math.abs(signedArea(hull));
  // If the convex hull adds little area (e.g. finger joints or curved arch with small tabs),
  // use a compact outward hull so NFP complexity stays O(1) while strictly enclosing the part.
  if (hullArea <= polyArea * 1.35 || (hull.length > 24 && hullArea <= boxArea * 0.9)) {
    const compact = hull.length > 12 ? decimateConvexHullOutward(hull, 12) : hull;
    if (compact.length < ring.length) {
      return compact;
    }
  }
  return ring.slice();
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
 * Extract the largest closed exterior polygon from an SVG element (such as a
 * per-instance `<g data-instance-id="...">`) in part-local model XY coordinates,
 * given the part's local origin `(0, 0)` in SVG page coordinates (`x_local = sx - ox`,
 * `y_local = oy - sy`).
 */
export function extractExteriorPolygonFromElement(
  scope: SvgElement,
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
  const svgRings = extractSvgContours(scope, root);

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

/**
 * Extract the largest closed exterior polygon from a FluidCAD top-view SVG
 * in model XY coordinates (reversing FluidCAD SvgWriter's `top - y` flip).
 */
export function extractExteriorPolygon(svg: string, fallbackBounds: Bounds2D): PackerPoint2D[] {
  const fallback = rectRing(
    fallbackBounds.minX,
    fallbackBounds.minY,
    fallbackBounds.maxX,
    fallbackBounds.maxY,
  );
  if (!svg || !svg.includes('<svg')) {
    return fallback;
  }

  let root: Svg;
  try {
    ({ root } = parseSvgDocument(svg));
  } catch {
    return fallback;
  }

  const scope = (root.findOne('#visible') ?? root) as SvgElement;
  return extractExteriorPolygonFromElement(scope, root, { x: 0, y: fallbackBounds.maxY }, fallbackBounds);
}

/** Deterministic shelf-pack fallback over 2D bounding boxes (guarantees a feasible layout). */
function shelfPack(contours: readonly PackerPoint2D[][], spacing: number): NestedPlacement[] {
  const boxes = contours.map(boundsOfRing);
  const sizes = boxes.map((b) => ({ w: b.maxX - b.minX, h: b.maxY - b.minY }));
  const order = sizes.map((_, idx) => idx).sort((a, b) => sizes[b].h - sizes[a].h);

  const totalArea = sizes.reduce((acc, s) => acc + (s.w + spacing) * (s.h + spacing), 0);
  const maxW = Math.max(...sizes.map((s) => s.w));
  const targetWidth = Math.max(maxW, Math.sqrt(totalArea) * 1.1);

  const placements: NestedPlacement[] = new Array(contours.length);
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
    placements[idx] = {
      x: tx,
      y: ty,
      rotationDegrees: 0,
      placedBounds: { minX: x, minY: y, maxX: x + w, maxY: y + h },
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
 * Pack panel bounding boxes using `@0xdoublesharp/bin-packing-wasm`'s 2D MaxRects/Skyline solver
 * across several aspect ratios. Fast (~10 ms) and typically reaches >90% utilization on rectangles.
 */
function rectPack2D(
  workingContours: readonly PackerPoint2D[][],
  items: readonly NestItemInput[],
  spacing: number,
  gap: number,
): NestResult | null {
  const boxes = workingContours.map(boundsOfRing);
  const sizes = boxes.map((b) => ({ w: b.maxX - b.minX, h: b.maxY - b.minY }));

  const totalArea = sizes.reduce((acc, s) => acc + (s.w + gap) * (s.h + gap), 0);
  const side = Math.sqrt(totalArea);
  const maxDim = Math.max(...sizes.map((s) => Math.max(s.w, s.h)));
  const sumDim = sizes.reduce((acc, s) => acc + Math.max(s.w, s.h) + gap, 0);

  // Scale millimetres into u32 integer units (0.01 mm precision, or coarser for huge sheets).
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
          const w = sizes[idx].w;
          const h = sizes[idx].h;
          const rotationDegrees = p.rotated ? 90 : 0;
          const tx = p.rotated ? px + box.maxY : px - box.minX;
          const ty = p.rotated ? py - box.minX : py - box.minY;
          byIndex[idx] = {
            x: tx,
            y: ty,
            rotationDegrees,
            placedBounds: {
              minX: px,
              minY: py,
              maxX: px + (p.rotated ? h : w),
              maxY: py + (p.rotated ? w : h),
            },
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

/**
 * Nest 2D panels tightly using `@0xdoublesharp/bin-packing-wasm` (combining 2D MaxRects/Skyline
 * for tight rectangular layouts with irregular polygon nesting for concave interlocking),
 * keeping a shelf-pack fallback and guaranteeing fixed orientation + reserved bounding boxes
 * for named (`partId`) panels.
 */
export function nestPanels(items: readonly NestItemInput[], spacing = DEFAULT_PACK_SPACING): NestResult {
  if (!Number.isFinite(spacing) || spacing < MIN_PACK_SPACING) {
    throw new Error(`Pack spacing must be at least ${MIN_PACK_SPACING} mm, got ${spacing}.`);
  }
  if (items.length === 0) {
    throw new Error('Cannot pack an empty list of panels.');
  }

  const workingContours = items.map((item) => {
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

  const gap = spacing + CLEARANCE_PAD;
  let best = normalizePlacements(shelfPack(workingContours, gap));
  if (items.length === 1) {
    return best;
  }

  let bestArea = sheetAreaScore(best, spacing);

  const rectCandidate = rectPack2D(workingContours, items, spacing, gap);
  if (rectCandidate) {
    const rectArea = sheetAreaScore(rectCandidate, spacing);
    if (rectArea < bestArea) {
      best = rectCandidate;
      bestArea = rectArea;
    }
  }

  // Run irregular polygon nesting whenever at least one unnamed panel is non-rectangular
  // (e.g., L-shapes, brackets, notches) so concave outlines can interlock.
  const hasIrregularUnnamed = workingContours.some((ring, idx) => {
    if (items[idx].fixedOrientation) return false;
    const box = boundsOfRing(ring);
    const boxArea = (box.maxX - box.minX) * (box.maxY - box.minY);
    return boxArea > 0 && Math.abs(signedArea(ring)) < boxArea * 0.96;
  });

  if (hasIrregularUnnamed) {
    const boxes = workingContours.map(boundsOfRing);
    const polyArea = workingContours.reduce((acc, ring) => acc + Math.abs(signedArea(ring)), 0);
    const minReqW = Math.max(
      ...boxes.map((b, i) =>
        items[i].fixedOrientation
          ? b.maxX - b.minX
          : Math.min(b.maxX - b.minX, b.maxY - b.minY),
      ),
    );
    const minReqH = Math.max(
      ...boxes.map((b, i) =>
        items[i].fixedOrientation
          ? b.maxY - b.minY
          : Math.min(b.maxX - b.minX, b.maxY - b.minY),
      ),
    );
    const sumW = boxes.reduce((acc, b) => acc + (b.maxX - b.minX) + gap, 0);
    const sumH = boxes.reduce((acc, b) => acc + (b.maxY - b.minY) + gap, 0);

    // Try several tight bin sizes derived from true polygon area (with generous headroom) so
    // solveIrregular's bin-corner candidates stay close together instead of sprawling.
    const targetArea = Math.max(polyArea * 1.45, bestArea * 0.98);
    const targetSide = Math.sqrt(targetArea);
    const candidateBins: Array<[number, number]> = [
      [Math.max(minReqW + gap, targetSide * 0.8), Math.max(minReqH + gap, targetSide * 1.28)],
      [Math.max(minReqW + gap, targetSide * 1.02), Math.max(minReqH + gap, targetSide * 1.02)],
      [Math.max(minReqW + gap, targetSide * 1.28), Math.max(minReqH + gap, targetSide * 0.8)],
      [Math.max(best.sheetBounds.maxX * 1.15, sumW + gap), Math.max(best.sheetBounds.maxY * 1.15, sumH + gap)],
    ];

    const demands: IrregularDemand[] = workingContours.map((vertices, idx) => ({
      name: String(idx),
      shape: {
        components: [
          {
            exterior: {
              kind: 'polygon',
              vertices: items[idx].fixedOrientation ? vertices : simplifyForIrregularNesting(vertices),
            },
          },
        ],
      },
      quantity: 1,
      allowed_rotations: items[idx].fixedOrientation
        ? [{ start: 0, end: 0 }]
        : [{ start: 0, end: 360 }],
      can_mirror: false,
    }));

    for (const [binW, binH] of candidateBins) {
      try {
        const solution = solveIrregular(
          {
            bins: [
              {
                name: 'sheet',
                shape: {
                  components: [
                    { exterior: { kind: 'polygon', vertices: rectRing(0, 0, binW, binH) } },
                  ],
                },
                quantity: 1,
              },
            ],
            demands,
          },
          {
            objective: 'open_dimension_xy',
            item_spacing: gap,
            rotation_step_degrees: 90,
          },
        );

        if (solution.feasible && solution.layouts.length === 1) {
          const placed = solution.layouts[0].placements;
          if (placed.length === items.length) {
            const byIndex = new Array<NestedPlacement>(items.length);
            let valid = true;
            for (const p of placed) {
              const idx = p.demand_index;
              if (idx < 0 || idx >= items.length || byIndex[idx] !== undefined) {
                valid = false;
                break;
              }
              const rot = items[idx].fixedOrientation ? 0 : p.rotation_degrees;
              if (
                items[idx].fixedOrientation &&
                Math.abs(((p.rotation_degrees % 360) + 360) % 360) > 1e-6
              ) {
                valid = false;
                break;
              }
              const transformed = transformRing(workingContours[idx], p.x, p.y, rot);
              byIndex[idx] = {
                x: p.x,
                y: p.y,
                rotationDegrees: rot,
                placedBounds: boundsOfRing(transformed),
              };
            }

            if (valid) {
              const candidate = normalizePlacements(byIndex);
              const candidateArea = sheetAreaScore(candidate, spacing);
              if (candidateArea < bestArea) {
                best = candidate;
                bestArea = candidateArea;
              }
            }
          }
        }
      } catch {
        // Ignore individual bin failures; keep the best valid layout found so far.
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
