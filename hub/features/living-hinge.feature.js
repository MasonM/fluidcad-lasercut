import { Feature, defineFeature } from 'fluidcad/sdk';
import { ShapeFactory, ShapeOps } from 'fluidcad/sdk/kernel';
import { Matrix4, Plane, Point, Vector3d } from 'fluidcad/math';

/** Small overhang so alternating open-ended slots break cleanly past the panel edges. */
const SLOT_EDGE_OVERHANG = 0.01;
/** Extra depth pad past both sheet faces so through-cuts never leave coplanar skins. */
const THROUGH_PAD = 0.5;

/**
 * Resolve a deterministic sheet-local frame `(xDir, yDir, zDir)` on the picked planar face,
 * plus the sheet thickness along `zDir` inferred from the owning solid in `ctx`.
 */
function facePoints(face) {
  const pts = [];
  for (const edge of face.getSubShapes('edge')) {
    pts.push(edge.getFirstPoint(), edge.getLastPoint());
  }
  return pts;
}

function sheetFrameForFaces(faces, ctx) {
  const firstPlane = faces[0].getPlane();
  const n = firstPlane.normal.normalize();
  const firstDist =
    firstPlane.origin.x * n.x + firstPlane.origin.y * n.y + firstPlane.origin.z * n.z;

  const points = [];
  for (const f of faces) {
    const plane = f.getPlane();
    const fn = plane.normal.normalize();
    if (fn.dot(n) < 0.9999) {
      throw new Error('livingHinge: all picked faces must be coplanar and face the same direction.');
    }
    const dist = plane.origin.x * n.x + plane.origin.y * n.y + plane.origin.z * n.z;
    if (Math.abs(dist - firstDist) > 1e-3) {
      throw new Error('livingHinge: all picked faces must lie in the same plane.');
    }
    points.push(...facePoints(f));
  }
  if (points.length < 3) {
    throw new Error('livingHinge: picked face must have at least 3 vertices.');
  }

  let xDir;
  let yDir;
  let zDir;
  const worldZ = Vector3d.unitZ();
  if (Math.abs(n.dot(worldZ)) > 0.99) {
    // XY sheet: align directly with panel-local X/Y/+Z so (x, y) match sheet coordinates 1:1.
    xDir = Vector3d.unitX();
    yDir = Vector3d.unitY();
    zDir = worldZ;
  } else {
    zDir = n;
    xDir = firstPlane.xDirection.normalize();
    yDir = zDir.cross(xDir).normalize();
  }

  let yMin = Infinity;
  let yMax = -Infinity;
  let faceZ = 0;
  for (const p of points) {
    const y = p.x * yDir.x + p.y * yDir.y + p.z * yDir.z;
    const z = p.x * zDir.x + p.y * zDir.y + p.z * zDir.z;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
    faceZ += z;
  }
  faceZ /= points.length;

  // Infer zMin..zMax of the owning sheet solid from live solids in scope.
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const obj of ctx.getSceneObjects()) {
    for (const shape of obj.getShapes({ excludeMeta: false }, 'solid')) {
      const box = ShapeOps.getExactBoundingBox(shape);
      const corners = [
        [box.minX, box.minY, box.minZ],
        [box.maxX, box.minY, box.minZ],
        [box.minX, box.maxY, box.minZ],
        [box.maxX, box.maxY, box.minZ],
        [box.minX, box.minY, box.maxZ],
        [box.maxX, box.minY, box.maxZ],
        [box.minX, box.maxY, box.maxZ],
        [box.maxX, box.maxY, box.maxZ],
      ];
      for (const [cx, cy, cz] of corners) {
        const z = cx * zDir.x + cy * zDir.y + cz * zDir.z;
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
    }
  }

  if (!Number.isFinite(zMin) || zMax - zMin <= 1e-6) {
    zMin = faceZ - 3;
    zMax = faceZ;
  }

  return {
    xDir,
    yDir,
    zDir,
    faceYMin: yMin,
    faceHeight: yMax - yMin,
    zMin,
    zMax,
    thickness: zMax - zMin,
  };
}

export class LivingHinge extends Feature.with({
  face: {
    picker: 'face',
    surface: 'planar',
    label: 'Sheet face',
    description: 'Top or bottom planar face of the sheet to cut the living hinge through.',
  },
  x: {
    type: 'length',
    default: 0,
    label: 'Start X',
    description: 'Start of the bend zone along the sheet X axis.',
  },
  width: {
    type: 'length',
    default: 10,
    min: 0,
    label: 'Zone width',
    description: 'Developed width of the living hinge across the bend.',
  },
  y: {
    type: 'length',
    optional: true,
    label: 'Start Y',
    description: 'Lower Y bound of the hinge slots (defaults to the face minimum Y).',
  },
  height: {
    type: 'length',
    optional: true,
    min: 0,
    label: 'Zone height',
    description: 'Height of the hinge along the bend axis (defaults to the full face height).',
  },
  pitch: {
    type: 'length',
    optional: true,
    min: 0,
    label: 'Slot pitch',
    description: 'Minimum spacing between alternating slot centres (defaults to thickness / 2).',
  },
  bridge: {
    type: 'length',
    optional: true,
    min: 0,
    label: 'End bridge',
    description: 'Uncut material left at the alternating ends of the slots (defaults to 2/3 of thickness).',
  },
  slotWidth: {
    type: 'length',
    default: 0.4,
    min: 0,
    label: 'Slot width',
    description: 'Width of each cut kerf slot.',
  },
  depth: {
    type: 'length',
    optional: true,
    min: 0,
    label: 'Cut depth',
    description: 'Through-cut depth (defaults to the sheet thickness).',
  },
}) {
  static id = 'livingHinge';

  buildTool(ctx) {
    const faces = this.facesOf(this.values.face);
    if (faces.length === 0) {
      throw new Error('livingHinge: pick at least one planar sheet face.');
    }

    const frameInfo = sheetFrameForFaces(faces, ctx);
    const thickness = this.values.depth ?? frameInfo.thickness;
    const x = this.values.x;
    const width = this.values.width;
    const y = this.values.y ?? frameInfo.faceYMin;
    const height = this.values.height ?? frameInfo.faceHeight;
    const pitch = this.values.pitch ?? thickness / 2;
    const bridge = this.values.bridge ?? (thickness * 2) / 3;
    const slotWidth = this.values.slotWidth;

    if (!(width > 0) || !(height > 0)) {
      throw new Error(`livingHinge: dimensions must be positive, got ${width}x${height}.`);
    }
    if (!(pitch > slotWidth && slotWidth > 0)) {
      throw new Error(
        `livingHinge: pitch (${pitch}) must exceed its positive slotWidth (${slotWidth}).`,
      );
    }
    if (!(bridge > 0 && height > 2 * bridge)) {
      throw new Error(
        `livingHinge: height (${height}) must exceed twice the end bridge (${bridge}).`,
      );
    }
    if (width < 2 * pitch) {
      throw new Error(
        `livingHinge: needs at least two slot columns (width=${width}, pitch=${pitch}).`,
      );
    }

    const columns = Math.floor(width / pitch + 1e-9);
    const zStart = frameInfo.zMin - THROUGH_PAD;
    const zEnd = frameInfo.zMax + THROUGH_PAD;
    const matrix = Matrix4.fromBasis(
      frameInfo.xDir,
      frameInfo.yDir,
      frameInfo.zDir,
      Point.origin(),
    );

    const tools = [];
    for (let i = 0; i < columns; i++) {
      const slotX = x + ((i + 0.5) * width) / columns - slotWidth / 2;
      const slotY = y + (i % 2 === 0 ? -SLOT_EDGE_OVERHANG : bridge);
      const slotH = height - bridge + SLOT_EDGE_OVERHANG;

      const localBox = this.occ(({ oc, track }) => {
        const p1 = new oc.gp_Pnt(slotX, slotY, zStart);
        const p2 = new oc.gp_Pnt(slotX + slotWidth, slotY + slotH, zEnd);
        const maker = new oc.BRepPrimAPI_MakeBox(p1, p2);
        return ShapeFactory.fromShape(track(maker.Shape()));
      });
      const placed = ShapeOps.transform(localBox, matrix);
      localBox.dispose();
      tools.push(placed);
    }

    this.setBuckets({
      startPlane: new Plane(
        new Point(
          frameInfo.zDir.x * frameInfo.zMax,
          frameInfo.zDir.y * frameInfo.zMax,
          frameInfo.zDir.z * frameInfo.zMax,
        ),
        frameInfo.xDir,
        frameInfo.zDir,
      ),
    });

    return tools;
  }
}

export const livingHinge = defineFeature(LivingHinge, {
  label: 'Living Hinge',
  description: 'Cut alternating flexible kerf slots across a bend zone on a planar sheet face.',
  group: 'modify',
  operations: ['remove'],
  ghost: 'always',
  call: [
    'face',
    {
      x: 'x',
      y: 'y',
      width: 'width',
      height: 'height',
      pitch: 'pitch',
      bridge: 'bridge',
      slotWidth: 'slotWidth',
      depth: 'depth',
    },
  ],
});
