import { PathArray, type Element as SvgElement, type Svg } from '@svgdotjs/svg.js';
import { exactPlacedBounds2D, type Bounds2D } from './pack.js';
import { parseSvgDocument } from './svg.js';

export const SVG_DEFAULT_STROKE_WIDTH_MM = 0.25;
export const SVG_DEFAULT_MARGIN_MM = 5;
export const FLUIDCAD_METADATA_ID = 'fluidcad-export-metadata';

const LAYER_ORDER = ['hidden', 'tangent', 'visible'] as const;
type LayerName = (typeof LAYER_ORDER)[number];

const LAYER_STROKES: Record<LayerName, string> = {
  visible: '#000000',
  tangent: '#c0c0c0',
  hidden: '#808080',
};
const LAYER_LABELS: Record<LayerName, string> = {
  visible: 'Visible',
  tangent: 'Tangent',
  hidden: 'Hidden',
};
const HIDDEN_DASH_WIDTHS = 12;
const HIDDEN_GAP_WIDTHS = 4;

type PathCommand =
  | readonly ['M', number, number]
  | readonly ['L', number, number]
  | readonly ['Q', number, number, number, number]
  | readonly ['C', number, number, number, number, number, number]
  | readonly ['A', number, number, number, number, number, number, number]
  | readonly ['Z'];

type PartSvgPrimitive =
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'path'; commands: readonly PathCommand[] };

export interface ParsedPartSvg {
  layers: Record<LayerName, PartSvgPrimitive[]>;
}

export interface FluidCadExportGroupMetadata {
  id: string;
  name: string;
  partName: string;
  material?: string;
  properties?: Record<string, unknown>;
  origin: { x: number; y: number };
  bounds: { min: { x: number; y: number }; max: { x: number; y: number } } | null;
}

export interface ParsedFluidCadPanel {
  id: string;
  name: string;
  partName: string;
  material?: string;
  properties?: Record<string, unknown>;
  /** Part-local origin `(0, 0)` in input-SVG page coordinates (Y down). */
  origin: { x: number; y: number };
  /** Part-local 2D bounding box in model XY coordinates (Y up). */
  localBounds: Bounds2D;
  /** Parsed primitives per layer, still in input-SVG page coordinates. */
  part: ParsedPartSvg;
  /** `#visible` `<g>` DOM element for contour extraction during irregular nesting, if present. */
  visibleElement: SvgElement | null;
}

export interface ParsedFluidCadSvg {
  root: Svg;
  title?: string;
  unit: string;
  panels: ParsedFluidCadPanel[];
}

export interface SheetPlacementItem {
  part: ParsedPartSvg;
  /** Part-local origin `(0, 0)` in input-SVG page coordinates (Y down). */
  origin: { x: number; y: number };
  /** Local-frame 2D bounding box of the part before flip/rotation/translation. */
  bounds: Bounds2D;
  /** Model-space placement: translate by (x, y) after optional flip and CCW rotationDegrees. */
  placement: { x: number; y: number; rotationDegrees: number };
  flipForCut: boolean;
}

export interface ComposeSheetSvgOptions {
  title?: string;
  strokeWidth?: number;
  margin?: number;
}

function fmtNum(value: number, decimals = 7): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Cannot write non-finite SVG coordinate: ${value}`);
  }
  let text = value.toFixed(decimals);
  if (text.includes('.')) {
    text = text.replace(/0+$/, '').replace(/\.$/, '');
  }
  return text === '-0' ? '0' : text;
}

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function cosSinDeg(deg: number): readonly [number, number] {
  const norm = ((deg % 360) + 360) % 360;
  if (norm === 0) return [1, 0];
  if (norm === 90) return [0, 1];
  if (norm === 180) return [-1, 0];
  if (norm === 270) return [0, -1];
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

function parsePathCommands(rawD: string): PathCommand[] {
  const trimmed = rawD.trim();
  if (!trimmed) {
    return [];
  }
  const cmds: PathCommand[] = [];
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  const segments = Array.from(new PathArray(trimmed)) as unknown as Array<[string, ...number[]]>;
  for (const seg of segments) {
    const type = String(seg[0]);
    const nums = seg.slice(1).map(Number);
    switch (type) {
      case 'M':
        curX = nums[0];
        curY = nums[1];
        startX = curX;
        startY = curY;
        cmds.push(['M', curX, curY]);
        break;
      case 'm':
        curX += nums[0];
        curY += nums[1];
        startX = curX;
        startY = curY;
        cmds.push(['M', curX, curY]);
        break;
      case 'L':
        curX = nums[0];
        curY = nums[1];
        cmds.push(['L', curX, curY]);
        break;
      case 'l':
        curX += nums[0];
        curY += nums[1];
        cmds.push(['L', curX, curY]);
        break;
      case 'H':
        curX = nums[0];
        cmds.push(['L', curX, curY]);
        break;
      case 'h':
        curX += nums[0];
        cmds.push(['L', curX, curY]);
        break;
      case 'V':
        curY = nums[0];
        cmds.push(['L', curX, curY]);
        break;
      case 'v':
        curY += nums[0];
        cmds.push(['L', curX, curY]);
        break;
      case 'Q':
        curX = nums[2];
        curY = nums[3];
        cmds.push(['Q', nums[0], nums[1], curX, curY]);
        break;
      case 'q': {
        const x1 = curX + nums[0];
        const y1 = curY + nums[1];
        curX += nums[2];
        curY += nums[3];
        cmds.push(['Q', x1, y1, curX, curY]);
        break;
      }
      case 'C':
        curX = nums[4];
        curY = nums[5];
        cmds.push(['C', nums[0], nums[1], nums[2], nums[3], curX, curY]);
        break;
      case 'c': {
        const x1 = curX + nums[0];
        const y1 = curY + nums[1];
        const x2 = curX + nums[2];
        const y2 = curY + nums[3];
        curX += nums[4];
        curY += nums[5];
        cmds.push(['C', x1, y1, x2, y2, curX, curY]);
        break;
      }
      case 'A':
        curX = nums[5];
        curY = nums[6];
        cmds.push(['A', nums[0], nums[1], nums[2], nums[3], nums[4], curX, curY]);
        break;
      case 'a':
        curX += nums[5];
        curY += nums[6];
        cmds.push(['A', nums[0], nums[1], nums[2], nums[3], nums[4], curX, curY]);
        break;
      case 'Z':
      case 'z':
        curX = startX;
        curY = startY;
        cmds.push(['Z']);
        break;
      default:
        throw new Error(`Unsupported SVG path command "${type}" from FluidCAD drawing export.`);
    }
  }
  return cmds;
}

function collectLayerPrimitives(node: SvgElement, out: PartSvgPrimitive[]): void {
  const tag = String(node.type).toLowerCase();
  if (tag === 'circle') {
    out.push({
      kind: 'circle',
      cx: Number(node.attr('cx') ?? 0),
      cy: Number(node.attr('cy') ?? 0),
      r: Number(node.attr('r') ?? 0),
    });
    return;
  }
  if (tag === 'path') {
    const rawD = String(node.attr('d') ?? '');
    const commands = parsePathCommands(rawD);
    if (commands.length > 0) {
      out.push({ kind: 'path', commands });
    }
    return;
  }
  if (tag === 'g' || tag === 'svg') {
    for (const child of node.children()) {
      collectLayerPrimitives(child as SvgElement, out);
    }
  }
}

/**
 * Parse a single-part top-view SVG emitted by FluidCAD's `SvgWriter` into its layer primitives.
 */
export function parsePartSvg(svgText: string): ParsedPartSvg {
  const layers: Record<LayerName, PartSvgPrimitive[]> = {
    hidden: [],
    tangent: [],
    visible: [],
  };
  const { root } = parseSvgDocument(svgText);
  for (const child of root.children()) {
    const el = child as SvgElement;
    const tag = String(el.type).toLowerCase();
    if (tag === 'g') {
      const id = String(el.attr('id') ?? '');
      const layer: LayerName =
        id === 'hidden' || id === 'tangent' || id === 'visible' ? id : 'visible';
      collectLayerPrimitives(el, layers[layer]);
    } else if (tag === 'circle' || tag === 'path') {
      collectLayerPrimitives(el, layers.visible);
    }
  }
  return { layers };
}

function emptyLayers(): Record<LayerName, PartSvgPrimitive[]> {
  return { hidden: [], tangent: [], visible: [] };
}

function boundsOfPrimitives(layers: Record<LayerName, PartSvgPrimitive[]>): Bounds2D | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const layer of LAYER_ORDER) {
    for (const prim of layers[layer]) {
      if (prim.kind === 'circle') {
        include(prim.cx - prim.r, prim.cy - prim.r);
        include(prim.cx + prim.r, prim.cy + prim.r);
      } else {
        for (const cmd of prim.commands) {
          switch (cmd[0]) {
            case 'M':
            case 'L':
              include(cmd[1], cmd[2]);
              break;
            case 'Q':
              include(cmd[1], cmd[2]);
              include(cmd[3], cmd[4]);
              break;
            case 'C':
              include(cmd[1], cmd[2]);
              include(cmd[3], cmd[4]);
              include(cmd[5], cmd[6]);
              break;
            case 'A':
              include(cmd[6], cmd[7]);
              break;
            case 'Z':
              break;
          }
        }
      }
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * Parse a flat SVG exported by FluidCAD (`fluidcad export svg --plane top --flat`,
 * or a single-part SVG) into per-instance panels carrying identity, material,
 * custom `property()` metadata, local origin, and 2D local bounds.
 */
export function parseFluidCadSvg(svgText: string): ParsedFluidCadSvg {
  const { root } = parseSvgDocument(svgText);
  const titleEl = root.findOne('title');
  const title = titleEl?.node.textContent?.trim() || undefined;

  const metaEl = root.findOne(`metadata#${FLUIDCAD_METADATA_ID}`);
  if (metaEl?.node.textContent?.trim()) {
    const parsedMeta = JSON.parse(metaEl.node.textContent) as {
      version?: number;
      unit?: string;
      groups?: FluidCadExportGroupMetadata[];
    };
    if (!Array.isArray(parsedMeta.groups)) {
      throw new Error(`Invalid <metadata id="${FLUIDCAD_METADATA_ID}">: missing groups array.`);
    }

    const layersByGroup = new Map<string, Record<LayerName, PartSvgPrimitive[]>>();
    const visibleElByGroup = new Map<string, SvgElement>();

    for (const child of root.children()) {
      const layerEl = child as SvgElement;
      if (String(layerEl.type).toLowerCase() !== 'g') {
        continue;
      }
      const id = String(layerEl.attr('id') ?? '');
      const layer: LayerName =
        id === 'hidden' || id === 'tangent' || id === 'visible' ? id : 'visible';

      for (const sub of layerEl.children()) {
        const subEl = sub as SvgElement;
        if (String(subEl.type).toLowerCase() !== 'g') {
          continue;
        }
        const instanceId = subEl.attr('data-instance-id');
        if (typeof instanceId !== 'string' || instanceId.length === 0) {
          continue;
        }
        let layers = layersByGroup.get(instanceId);
        if (!layers) {
          layers = emptyLayers();
          layersByGroup.set(instanceId, layers);
        }
        collectLayerPrimitives(subEl, layers[layer]);
        if (layer === 'visible' && !visibleElByGroup.has(instanceId)) {
          visibleElByGroup.set(instanceId, subEl);
        }
      }
    }

    const panels: ParsedFluidCadPanel[] = [];
    for (const g of parsedMeta.groups) {
      const layers = layersByGroup.get(g.id);
      if (!layers) {
        continue;
      }
      const hasAny = LAYER_ORDER.some((layer) => layers[layer].length > 0);
      if (!hasAny) {
        continue;
      }
      const svgBounds = g.bounds
        ? {
            minX: g.bounds.min.x,
            minY: g.bounds.min.y,
            maxX: g.bounds.max.x,
            maxY: g.bounds.max.y,
          }
        : boundsOfPrimitives(layers);
      if (!svgBounds) {
        continue;
      }

      // Input SVG has X right, Y down, with part-local (0, 0) at g.origin.
      // Recover exact part-local model XY bounds (Y up): x = sx - ox, y = oy - sy.
      const localBounds: Bounds2D = {
        minX: svgBounds.minX - g.origin.x,
        maxX: svgBounds.maxX - g.origin.x,
        minY: g.origin.y - svgBounds.maxY,
        maxY: g.origin.y - svgBounds.minY,
      };

      panels.push({
        id: g.id,
        name: g.name,
        partName: g.partName,
        ...(g.material !== undefined ? { material: g.material } : {}),
        ...(g.properties !== undefined ? { properties: g.properties } : {}),
        origin: { x: g.origin.x, y: g.origin.y },
        localBounds,
        part: { layers },
        visibleElement: visibleElByGroup.get(g.id) ?? null,
      });
    }

    return { root, title, unit: parsedMeta.unit ?? 'mm', panels };
  }

  // Fallback for ungrouped SVGs (e.g. a bare .part.js without part() wrapper).
  const layers = emptyLayers();
  let visibleScope: SvgElement | null = null;
  for (const child of root.children()) {
    const el = child as SvgElement;
    const tag = String(el.type).toLowerCase();
    if (tag === 'g') {
      const id = String(el.attr('id') ?? '');
      const layer: LayerName =
        id === 'hidden' || id === 'tangent' || id === 'visible' ? id : 'visible';
      collectLayerPrimitives(el, layers[layer]);
      if (layer === 'visible') {
        visibleScope = el;
      }
    } else if (tag === 'circle' || tag === 'path') {
      collectLayerPrimitives(el, layers.visible);
    }
  }

  const hasAny = LAYER_ORDER.some((layer) => layers[layer].length > 0);
  if (!hasAny) {
    return { root, title, unit: 'mm', panels: [] };
  }

  const svgBounds = boundsOfPrimitives(layers)!;
  const origin = { x: 0, y: svgBounds.maxY };
  const localBounds: Bounds2D = {
    minX: svgBounds.minX - origin.x,
    maxX: svgBounds.maxX - origin.x,
    minY: origin.y - svgBounds.maxY,
    maxY: origin.y - svgBounds.minY,
  };

  return {
    root,
    title,
    unit: 'mm',
    panels: [
      {
        id: 'part-0',
        name: title ?? 'Drawing',
        partName: title ?? 'Drawing',
        origin,
        localBounds,
        part: { layers },
        visibleElement: visibleScope ?? (root as unknown as SvgElement),
      },
    ],
  };
}

function normalizeArcRotation(degrees: number): number {
  let d = degrees - 180 * Math.round(degrees / 180);
  if (d <= -90) {
    d += 180;
  }
  return d;
}

function renderPrimitive(
  prim: PartSvgPrimitive,
  origin: { x: number; y: number },
  sheetTop: number,
  placement: { x: number; y: number; rotationDegrees: number },
  flipForCut: boolean,
): string {
  const [cosT, sinT] = cosSinDeg(placement.rotationDegrees);
  const mapPoint = (sx: number, sy: number): readonly [number, number] => {
    const x0 = sx - origin.x;
    const y0 = origin.y - sy;
    const x1 = flipForCut ? -x0 : x0;
    const sheetX = x1 * cosT - y0 * sinT + placement.x;
    const sheetY = x1 * sinT + y0 * cosT + placement.y;
    return [sheetX, sheetTop - sheetY];
  };

  if (prim.kind === 'circle') {
    const [cx, cy] = mapPoint(prim.cx, prim.cy);
    return `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(prim.r)}"/>`;
  }

  const tokens: string[] = [];
  for (const cmd of prim.commands) {
    switch (cmd[0]) {
      case 'M': {
        const [x, y] = mapPoint(cmd[1], cmd[2]);
        tokens.push(`M ${fmtNum(x)} ${fmtNum(y)}`);
        break;
      }
      case 'L': {
        const [x, y] = mapPoint(cmd[1], cmd[2]);
        tokens.push(`L ${fmtNum(x)} ${fmtNum(y)}`);
        break;
      }
      case 'Q': {
        const [x1, y1] = mapPoint(cmd[1], cmd[2]);
        const [x, y] = mapPoint(cmd[3], cmd[4]);
        tokens.push(`Q ${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(x)} ${fmtNum(y)}`);
        break;
      }
      case 'C': {
        const [x1, y1] = mapPoint(cmd[1], cmd[2]);
        const [x2, y2] = mapPoint(cmd[3], cmd[4]);
        const [x, y] = mapPoint(cmd[5], cmd[6]);
        tokens.push(
          `C ${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(x2)} ${fmtNum(y2)} ${fmtNum(x)} ${fmtNum(y)}`,
        );
        break;
      }
      case 'A': {
        const [, rx, ry, rotSvg, largeArc, sweep, ex, ey] = cmd;
        const [x, y] = mapPoint(ex, ey);
        const alphaModel = -rotSvg;
        const alphaFlipped = flipForCut ? 180 - alphaModel : alphaModel;
        const newRot = normalizeArcRotation(-(alphaFlipped + placement.rotationDegrees));
        const newSweep = flipForCut ? 1 - sweep : sweep;
        tokens.push(
          `A ${fmtNum(rx)} ${fmtNum(ry)} ${fmtNum(newRot, 9)} ${largeArc} ${newSweep} ${fmtNum(x)} ${fmtNum(y)}`,
        );
        break;
      }
      case 'Z':
        tokens.push('Z');
        break;
    }
  }
  return `<path d="${tokens.join(' ')}"/>`;
}

/**
 * Compose a 1:1 flat sheet SVG (matching FluidCAD's `SvgWriter` format and Y-flip conventions)
 * from already-projected per-part SVGs and their placed sheet poses.
 */
export function composeSheetSvg(
  items: readonly SheetPlacementItem[],
  options: ComposeSheetSvgOptions = {},
): string {
  const stroke = options.strokeWidth ?? SVG_DEFAULT_STROKE_WIDTH_MM;
  const margin = options.margin ?? SVG_DEFAULT_MARGIN_MM;
  if (!Number.isFinite(stroke) || stroke <= 0) {
    throw new Error(`SVG stroke width must be a positive number of millimetres, got ${stroke}`);
  }
  if (!Number.isFinite(margin) || margin < 0) {
    throw new Error(`SVG margin must be zero or a positive number of millimetres, got ${margin}`);
  }

  let sheetMinX = Infinity;
  let sheetMinY = Infinity;
  let sheetMaxX = -Infinity;
  let sheetMaxY = -Infinity;

  for (const item of items) {
    const b = exactPlacedBounds2D(
      item.bounds,
      item.flipForCut,
      item.placement.x,
      item.placement.y,
      item.placement.rotationDegrees,
    );
    if (b.minX < sheetMinX) sheetMinX = b.minX;
    if (b.minY < sheetMinY) sheetMinY = b.minY;
    if (b.maxX > sheetMaxX) sheetMaxX = b.maxX;
    if (b.maxY > sheetMaxY) sheetMaxY = b.maxY;
  }

  if (!Number.isFinite(sheetMinX)) {
    sheetMinX = 0;
    sheetMinY = 0;
    sheetMaxX = 0;
    sheetMaxY = 0;
  }

  const sheetTop = sheetMaxY;
  let left = sheetMinX - margin;
  let upper = -margin;
  let width = sheetMaxX - sheetMinX + 2 * margin;
  let height = sheetMaxY - sheetMinY + 2 * margin;
  if (!(width >= stroke)) {
    left -= (stroke - width) / 2;
    width = stroke;
  }
  if (!(height >= stroke)) {
    upper -= (stroke - height) / 2;
    height = stroke;
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" version="1.1"` +
      ` width="${fmtNum(width)}mm" height="${fmtNum(height)}mm"` +
      ` viewBox="${fmtNum(left)} ${fmtNum(upper)} ${fmtNum(width)} ${fmtNum(height)}">`,
    `  <title>${escapeXml(options.title ?? 'Drawing')}</title>`,
  ];

  for (const layer of LAYER_ORDER) {
    const elements: string[] = [];
    for (const item of items) {
      for (const prim of item.part.layers[layer]) {
        elements.push(
          renderPrimitive(prim, item.origin, sheetTop, item.placement, item.flipForCut),
        );
      }
    }
    if (elements.length === 0) {
      continue;
    }
    const layerStroke = layer === 'visible' ? stroke : stroke / 2;
    const dash =
      layer === 'hidden'
        ? ` stroke-dasharray="${fmtNum(stroke * HIDDEN_DASH_WIDTHS)} ${fmtNum(stroke * HIDDEN_GAP_WIDTHS)}"`
        : '';
    lines.push(
      `  <g id="${layer}" inkscape:groupmode="layer" inkscape:label="${LAYER_LABELS[layer]}"` +
        ` fill="none" stroke="${LAYER_STROKES[layer]}" stroke-width="${fmtNum(layerStroke)}"` +
        ` stroke-linecap="round" stroke-linejoin="round"${dash}>`,
    );
    for (const el of elements) {
      lines.push(`    ${el}`);
    }
    lines.push('  </g>');
  }

  lines.push('</svg>');
  return lines.join('\n') + '\n';
}
