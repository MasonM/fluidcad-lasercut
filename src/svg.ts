import { createSVGWindow } from 'svgdom';
import {
  Matrix,
  PathArray,
  Point,
  registerWindow,
  SVG,
  type Dom,
  type Element as SvgElement,
  type Path,
  type Polygon,
  type Polyline,
  type Svg,
} from '@svgdotjs/svg.js';

export interface SvgPoint {
  x: number;
  y: number;
}

interface SvgDocumentFrame {
  vbX: number;
  vbY: number;
  scaleX: number;
  scaleY: number;
  /** Document height in mm for SVG-to-CAD Y-axis flip, or `null` if unspecified. */
  docHeight: number | null;
}

export interface ExtractContoursOptions {
  /** Number of segments used per full circle / ellipse. Defaults to 32. */
  circleSegments?: number;
  /** Number of segments used per Bézier curve segment. Defaults to 12. */
  curveSegments?: number;
}

const SKIP_CONTAINERS = new Set([
  'defs',
  'clipPath',
  'clippath',
  'mask',
  'symbol',
  'pattern',
  'marker',
  'title',
  'desc',
  'metadata',
]);

const GEOMETRY_SELECTOR = 'path, rect, circle, ellipse, polygon, polyline';

let domInitialized = false;

function ensureSvgDom(): void {
  if (domInitialized) {
    return;
  }
  const win = createSVGWindow();
  registerWindow(win, win.document);
  domInitialized = true;
}

/**
 * Parse an SVG XML string into an `@svgdotjs/svg.js` `Svg` root element,
 * returning any leading `<?xml ...?>` prolog separately for round-trip serialization.
 */
export function parseSvgDocument(svgText: string): { root: Svg; prolog: string } {
  ensureSvgDom();
  let prolog = '';
  let body = svgText.trimStart();

  const xmlMatch = body.match(/^<\?xml\b[\s\S]*?\?>\s*/i);
  if (xmlMatch) {
    prolog = xmlMatch[0].trimEnd() + '\n';
    body = body.slice(xmlMatch[0].length);
  }
  const doctypeMatch = body.match(/^<!DOCTYPE\b[\s\S]*?>\s*/i);
  if (doctypeMatch) {
    body = body.slice(doctypeMatch[0].length);
  }

  const parsed = SVG(body);
  if (!parsed || parsed.type !== 'svg') {
    throw new Error('Input does not contain a valid root <svg> element.');
  }
  return { root: parsed as Svg, prolog };
}

function serializeSvgDocument(root: Svg, prolog = ''): string {
  return `${prolog}${root.svg()}\n`;
}

/** Read the text content of `<metadata id="...">` from an SVG string, or `null` if absent. */
export function readSvgMetadata(svgText: string, id: string): string | null {
  const { root } = parseSvgDocument(svgText);
  const el = root.findOne(`metadata#${id}`);
  if (!el) {
    return null;
  }
  return el.node.textContent ?? null;
}

/** Insert or replace `<metadata id="...">` inside an SVG string using the SVG DOM. */
export function writeSvgMetadata(svgText: string, id: string, textContent: string): string {
  const { root, prolog } = parseSvgDocument(svgText);
  const existing = root.findOne(`metadata#${id}`);
  if (existing) {
    existing.remove();
  }

  const meta = root.element('metadata');
  meta.id(id);
  meta.node.textContent = textContent;

  // Keep <metadata> near the top (right after <title>, or as the first child of <svg>).
  const title = root.findOne('title');
  if (title && title.parent()?.node === root.node) {
    title.after(meta);
  } else {
    root.add(meta, 0);
  }

  return serializeSvgDocument(root, prolog);
}

/** Parse an SVG length attribute (`"50mm"`, `"2in"`, `"100"`, etc.) into millimetres. */
function parseLengthMm(raw: unknown, dpi: number): number | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text || text.endsWith('%')) return null;

  const match = text.match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([a-zA-Z]*)$/);
  if (!match) return null;

  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;

  const unit = match[2].toLowerCase();
  switch (unit) {
    case '':
    case 'mm':
      return value;
    case 'cm':
      return value * 10;
    case 'in':
      return value * 25.4;
    case 'pt':
      return (value * 25.4) / 72;
    case 'pc':
      return (value * 25.4) / 6;
    case 'px':
      return (value * 25.4) / dpi;
    default:
      return null;
  }
}

/**
 * Resolve how root SVG user coordinates map to physical millimetres and determine
 * the document height used to flip SVG's downward Y axis into FluidCAD's upward Y axis.
 */
export function resolveSvgDocumentFrame(root: Svg, dpi = 96): SvgDocumentFrame {
  const widthMm = parseLengthMm(root.attr('width'), dpi);
  const heightMm = parseLengthMm(root.attr('height'), dpi);
  const hasViewBox = typeof root.attr('viewBox') === 'string' && root.attr('viewBox').trim() !== '';

  if (hasViewBox) {
    const vb = root.viewbox();
    if (Number.isFinite(vb.width) && vb.width > 0 && Number.isFinite(vb.height) && vb.height > 0) {
      let scaleX = 1;
      let scaleY = 1;
      let docHeight = vb.height;

      if (widthMm !== null && heightMm !== null) {
        scaleX = widthMm / vb.width;
        scaleY = heightMm / vb.height;
        docHeight = heightMm;
      } else if (widthMm !== null) {
        scaleX = widthMm / vb.width;
        scaleY = scaleX;
        docHeight = vb.height * scaleY;
      } else if (heightMm !== null) {
        scaleY = heightMm / vb.height;
        scaleX = scaleY;
        docHeight = heightMm;
      }

      return { vbX: vb.x, vbY: vb.y, scaleX, scaleY, docHeight };
    }
  }

  return {
    vbX: 0,
    vbY: 0,
    scaleX: 1,
    scaleY: 1,
    docHeight: heightMm,
  };
}

/** Sample an SVG elliptical arc (endpoint parameterization) into polyline points. */
function sampleSvgArc(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: number,
  sweep: number,
  x2: number,
  y2: number,
  circleSegments: number,
): SvgPoint[] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9 || rxIn === 0 || ryIn === 0) {
    return [{ x: x2, y: y2 }];
  }
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const coef = (largeArc === sweep ? -1 : 1) * (den > 1e-12 ? Math.sqrt(num / den) : 0);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angleBetween = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const clamped = Math.max(-1, Math.min(1, mag > 0 ? dot / mag : 1));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(clamped);
  };

  const theta1 = angleBetween(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angleBetween(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (sweep === 0 && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep === 1 && dTheta < 0) dTheta += 2 * Math.PI;

  const steps = Math.max(2, Math.ceil((Math.abs(dTheta) / (2 * Math.PI)) * circleSegments));
  const out: SvgPoint[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = theta1 + (dTheta * i) / steps;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    out.push({
      x: cx + cosPhi * rx * ct - sinPhi * ry * st,
      y: cy + sinPhi * rx * ct + cosPhi * ry * st,
    });
  }
  return out;
}

function samplePathElement(
  el: Path,
  circleSegments: number,
  curveSegments: number,
  open = false,
): SvgPoint[][] {
  // svgdom retains line breaks in Inkscape attributes; PathArray expects spaces.
  const rawD = String(el.attr('d') ?? '').trim().replace(/\s+/g, ' ');
  if (!rawD) {
    return [];
  }
  const segments = Array.from(new PathArray(rawD)) as unknown as Array<[string, ...number[]]>;
  if (open && (segments.some(([cmd]) => cmd === 'Z') || segments.filter(([cmd]) => cmd === 'M').length !== 1)) {
    throw new Error(`Expected one open subpath in #${el.id()}.`);
  }
  const rings: SvgPoint[][] = [];
  let current: SvgPoint[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let prevCmd = '';
  let lastCtrlX = 0;
  let lastCtrlY = 0;

  for (const seg of segments) {
    const cmd = seg[0];
    switch (cmd) {
      case 'M': {
        if (current.length >= 3) rings.push(current);
        current = [];
        cx = Number(seg[1]);
        cy = Number(seg[2]);
        sx = cx;
        sy = cy;
        current.push({ x: cx, y: cy });
        break;
      }
      case 'L': {
        cx = Number(seg[1]);
        cy = Number(seg[2]);
        current.push({ x: cx, y: cy });
        break;
      }
      case 'H': {
        cx = Number(seg[1]);
        current.push({ x: cx, y: cy });
        break;
      }
      case 'V': {
        cy = Number(seg[1]);
        current.push({ x: cx, y: cy });
        break;
      }
      case 'C': {
        const x1 = Number(seg[1]);
        const y1 = Number(seg[2]);
        const x2 = Number(seg[3]);
        const y2 = Number(seg[4]);
        const x3 = Number(seg[5]);
        const y3 = Number(seg[6]);
        for (let s = 1; s <= curveSegments; s++) {
          const t = s / curveSegments;
          const u = 1 - t;
          current.push({
            x: u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            y: u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
          });
        }
        lastCtrlX = x2;
        lastCtrlY = y2;
        cx = x3;
        cy = y3;
        break;
      }
      case 'S': {
        const x1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cx - lastCtrlX : cx;
        const y1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cy - lastCtrlY : cy;
        const x2 = Number(seg[1]);
        const y2 = Number(seg[2]);
        const x3 = Number(seg[3]);
        const y3 = Number(seg[4]);
        for (let s = 1; s <= curveSegments; s++) {
          const t = s / curveSegments;
          const u = 1 - t;
          current.push({
            x: u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            y: u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
          });
        }
        lastCtrlX = x2;
        lastCtrlY = y2;
        cx = x3;
        cy = y3;
        break;
      }
      case 'Q': {
        const x1 = Number(seg[1]);
        const y1 = Number(seg[2]);
        const x2 = Number(seg[3]);
        const y2 = Number(seg[4]);
        for (let s = 1; s <= curveSegments; s++) {
          const t = s / curveSegments;
          const u = 1 - t;
          current.push({
            x: u * u * cx + 2 * u * t * x1 + t * t * x2,
            y: u * u * cy + 2 * u * t * y1 + t * t * y2,
          });
        }
        lastCtrlX = x1;
        lastCtrlY = y1;
        cx = x2;
        cy = y2;
        break;
      }
      case 'T': {
        const x1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cx - lastCtrlX : cx;
        const y1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cy - lastCtrlY : cy;
        const x2 = Number(seg[1]);
        const y2 = Number(seg[2]);
        for (let s = 1; s <= curveSegments; s++) {
          const t = s / curveSegments;
          const u = 1 - t;
          current.push({
            x: u * u * cx + 2 * u * t * x1 + t * t * x2,
            y: u * u * cy + 2 * u * t * y1 + t * t * y2,
          });
        }
        lastCtrlX = x1;
        lastCtrlY = y1;
        cx = x2;
        cy = y2;
        break;
      }
      case 'A': {
        const rx = Number(seg[1]);
        const ry = Number(seg[2]);
        const rot = Number(seg[3]);
        const largeArc = Number(seg[4]);
        const sweep = Number(seg[5]);
        const nx = Number(seg[6]);
        const ny = Number(seg[7]);
        current.push(...sampleSvgArc(cx, cy, rx, ry, rot, largeArc, sweep, nx, ny, circleSegments));
        cx = nx;
        cy = ny;
        break;
      }
      case 'Z':
      case 'z': {
        if (current.length >= 3) rings.push(current);
        current = [];
        cx = sx;
        cy = sy;
        break;
      }
    }
    prevCmd = cmd;
  }

  if (current.length >= (open ? 2 : 3)) {
    rings.push(current);
  }
  return rings;
}

function sampleRectElement(el: SvgElement, circleSegments: number): SvgPoint[][] {
  const x = Number(el.attr('x') ?? 0);
  const y = Number(el.attr('y') ?? 0);
  const width = Number(el.attr('width') ?? 0);
  const height = Number(el.attr('height') ?? 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const rawRx = el.attr('rx');
  const rawRy = el.attr('ry');
  let rx = rawRx !== undefined ? Number(rawRx) : rawRy !== undefined ? Number(rawRy) : 0;
  let ry = rawRy !== undefined ? Number(rawRy) : rawRx !== undefined ? Number(rawRx) : 0;
  rx = Number.isFinite(rx) ? Math.max(0, Math.min(rx, width / 2)) : 0;
  ry = Number.isFinite(ry) ? Math.max(0, Math.min(ry, height / 2)) : 0;

  if (rx <= 1e-6 && ry <= 1e-6) {
    return [
      [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
    ];
  }

  const ring: SvgPoint[] = [{ x: x + rx, y }];
  ring.push({ x: x + width - rx, y });
  ring.push(...sampleSvgArc(x + width - rx, y, rx, ry, 0, 0, 1, x + width, y + ry, circleSegments));
  ring.push({ x: x + width, y: y + height - ry });
  ring.push(
    ...sampleSvgArc(x + width, y + height - ry, rx, ry, 0, 0, 1, x + width - rx, y + height, circleSegments),
  );
  ring.push({ x: x + rx, y: y + height });
  ring.push(...sampleSvgArc(x + rx, y + height, rx, ry, 0, 0, 1, x, y + height - ry, circleSegments));
  ring.push({ x, y: y + ry });
  ring.push(...sampleSvgArc(x, y + ry, rx, ry, 0, 0, 1, x + rx, y, circleSegments));
  return [ring];
}

function sampleEllipse(cx: number, cy: number, rx: number, ry: number, segments: number): SvgPoint[][] {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rx) || !Number.isFinite(ry)) {
    return [];
  }
  if (rx <= 0 || ry <= 0) return [];
  const ring: SvgPoint[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    ring.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return [ring];
}

function isHiddenOrNonRendered(el: Dom, stopAt: Dom): boolean {
  let cur: Dom | null = el;
  while (cur) {
    if (SKIP_CONTAINERS.has(cur.type)) return true;
    if (String(cur.attr('display') ?? '').trim().toLowerCase() === 'none') return true;
    if (String(cur.attr('visibility') ?? '').trim().toLowerCase() === 'hidden') return true;
    if (cur.node === stopAt.node) break;
    cur = cur.parent();
  }
  return false;
}

function accumulatedMatrix(el: SvgElement, root: Dom): Matrix {
  let m = new Matrix();
  let cur: Dom | null = el;
  while (cur && cur.node !== root.node) {
    if ('matrix' in cur && typeof (cur as SvgElement).matrix === 'function') {
      m = (cur as SvgElement).matrix().multiply(m);
    }
    cur = cur.parent();
  }
  return m;
}

export function extractOpenPaths(root: Svg, ids: readonly string[], options: ExtractContoursOptions) {
  const { x, y, width, height } = root.viewbox();
  if (!root.attr('viewBox') || ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error('Expected a valid SVG viewBox.');
  }
  const all = root.find('path');
  const paths = Object.fromEntries(ids.map((id) => {
    // Explicitly requested paths can be on hidden construction layers.
    const matches = all.filter((el) => el.attr('id') === id);
    if (matches.length !== 1) throw new Error(`Expected exactly one SVG path #${id}.`);
    const path = matches[0] as Path;
    const [points] = samplePathElement(path, options.circleSegments ?? 32, options.curveSegments ?? 12, true);
    if (!points) throw new Error(`Expected at least two points in #${id}.`);
    const matrix = accumulatedMatrix(path, root);
    return [id, points.map((p) => {
      const { x, y } = new Point(p.x, p.y).transform(matrix);
      return { x, y };
    })] as const;
  }));
  return { viewBox: { x, y, width, height }, paths };
}

/**
 * Extract all closed 2D polygon rings from geometry elements inside `scope`
 * (`<path>`, `<rect>`, `<circle>`, `<ellipse>`, `<polygon>`, `<polyline>`),
 * applying every nested SVG `transform` up to `root`.
 */
export function extractSvgContours(
  scope: Dom,
  root: Dom = scope,
  options: ExtractContoursOptions = {},
): SvgPoint[][] {
  const circleSegments = options.circleSegments ?? 32;
  const curveSegments = options.curveSegments ?? 12;
  const contours: SvgPoint[][] = [];

  for (const rawEl of scope.find(GEOMETRY_SELECTOR)) {
    const el = rawEl as SvgElement;
    if (isHiddenOrNonRendered(el, root)) {
      continue;
    }

    let localRings: SvgPoint[][] = [];
    switch (el.type) {
      case 'path':
        localRings = samplePathElement(el as Path, circleSegments, curveSegments);
        break;
      case 'rect':
        localRings = sampleRectElement(el, circleSegments);
        break;
      case 'circle': {
        const cx = Number(el.attr('cx') ?? 0);
        const cy = Number(el.attr('cy') ?? 0);
        const r = Number(el.attr('r') ?? 0);
        localRings = sampleEllipse(cx, cy, r, r, circleSegments);
        break;
      }
      case 'ellipse': {
        const cx = Number(el.attr('cx') ?? 0);
        const cy = Number(el.attr('cy') ?? 0);
        const rx = Number(el.attr('rx') ?? 0);
        const ry = Number(el.attr('ry') ?? 0);
        localRings = sampleEllipse(cx, cy, rx, ry, circleSegments);
        break;
      }
      case 'polygon':
      case 'polyline': {
        const pts = Array.from((el as Polygon | Polyline).array()) as unknown as Array<[number, number]>;
        if (pts.length >= 3) {
          localRings = [pts.map(([x, y]) => ({ x: Number(x), y: Number(y) }))];
        }
        break;
      }
    }

    if (localRings.length === 0) continue;

    const matrix = accumulatedMatrix(el, root);
    const isIdentity =
      matrix.a === 1 && matrix.b === 0 && matrix.c === 0 && matrix.d === 1 && matrix.e === 0 && matrix.f === 0;

    for (const ring of localRings) {
      if (ring.length < 3) continue;
      if (isIdentity) {
        contours.push(ring);
      } else {
        contours.push(
          ring.map((p) => {
            const tp = new Point(p.x, p.y).transform(matrix);
            return { x: tp.x, y: tp.y };
          }),
        );
      }
    }
  }

  return contours;
}

/**
 * Extract all closed 2D cut contours from an exported SVG document string (reading `#visible`
 * when present, as written by FluidCAD's SvgWriter, or the root `<svg>` otherwise).
 * Circles, ellipses, arcs, and Bézier segments are sampled into closed point rings in SVG coordinates.
 */
export function readSvgSubpaths(
  svgText: string,
  options: ExtractContoursOptions = {},
): SvgPoint[][] {
  const { root } = parseSvgDocument(svgText);
  const scope = root.findOne('#visible') ?? root;
  const contours = extractSvgContours(scope, root, options);
  if (contours.length === 0) {
    throw new Error('Expected at least one closed contour in the SVG.');
  }
  return contours;
}
