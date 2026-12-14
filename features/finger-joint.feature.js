import { Feature, defineFeature } from 'fluidcad/sdk';
import { ShapeFactory, ShapeOps } from 'fluidcad/sdk/kernel';
import { Matrix4, Plane, Point, Vector3d } from 'fluidcad/math';

/** Small overlap into/past the edge so fingers fuse cleanly and notches break through. */
const FINGER_OVERLAP = 0.01;

/**
 * Determine canonical orthonormal edge axes `(uAxis, tAxis, nAxis)` for a planar side face:
 * - `nAxis`: outward unit normal of the picked face
 * - `tAxis`: sheet thickness axis (world +Z for vertical side faces of XY panels;
 *            otherwise the shorter face extent axis)
 * - `uAxis = nAxis × tAxis`: clockwise perimeter tangent (matches `up -> +X`, `down -> -X`,
 *            `left -> +Y`, `right -> -Y` on XY sheets), giving right-handed `(uAxis, nAxis, tAxis)`.
 */
function facePoints(face) {
  const pts = [];
  for (const edge of face.getSubShapes('edge')) {
    pts.push(edge.getFirstPoint(), edge.getLastPoint());
  }
  return pts;
}

function faceEdgeFrame(face) {
  const plane = face.getPlane();
  const nAxis = plane.normal.normalize();
  const points = facePoints(face);
  if (points.length < 3) {
    throw new Error('fingerJoint: picked face must have at least 3 vertices.');
  }

  let tAxis;
  let uAxis;
  const worldZ = Vector3d.unitZ();
  if (Math.abs(nAxis.dot(worldZ)) < 0.01) {
    tAxis = worldZ;
    uAxis = nAxis.cross(tAxis).normalize();
  } else {
    const px = plane.xDirection.normalize();
    const py = plane.yDirection.normalize();
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      const vx = p.x * px.x + p.y * px.y + p.z * px.z;
      const vy = p.x * py.x + p.y * py.y + p.z * py.z;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
    }
    if (maxX - minX <= maxY - minY) {
      tAxis = px;
      uAxis = nAxis.cross(tAxis).normalize();
    } else {
      tAxis = py;
      uAxis = nAxis.cross(tAxis).normalize();
    }
  }

  let uMin = Infinity, uMax = -Infinity;
  let tMin = Infinity, tMax = -Infinity;
  let nSum = 0;
  for (const p of points) {
    const u = p.x * uAxis.x + p.y * uAxis.y + p.z * uAxis.z;
    const t = p.x * tAxis.x + p.y * tAxis.y + p.z * tAxis.z;
    const n = p.x * nAxis.x + p.y * nAxis.y + p.z * nAxis.z;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    nSum += n;
  }

  const nCoord = nSum / points.length;
  const span = uMax - uMin;
  const thickness = tMax - tMin;
  if (!(span > 1e-6) || !(thickness > 1e-6)) {
    throw new Error(`fingerJoint: degenerate edge face (span=${span}, thickness=${thickness}).`);
  }

  const origin = new Point(
    uAxis.x * uMin + nAxis.x * nCoord + tAxis.x * tMin,
    uAxis.y * uMin + nAxis.y * nCoord + tAxis.y * tMin,
    uAxis.z * uMin + nAxis.z * nCoord + tAxis.z * tMin,
  );
  const frame = Matrix4.fromBasis(uAxis, nAxis, tAxis, origin);
  const startPlane = new Plane(origin, uAxis, nAxis);

  return { frame, startPlane, span, thickness };
}

export class FingerJoint extends Feature.with({
  face: {
    picker: 'face',
    surface: 'planar',
    label: 'Edge face',
    description: 'Planar side face of the sheet along which to add fingers or cut mating notches.',
  },
  fingers: {
    type: 'integer',
    default: 4,
    min: 1,
    display: 'stepper',
    label: 'Fingers',
    description: 'Number of evenly spaced fingers along the edge (each occupies half a pitch).',
  },
  startWithTab: {
    type: 'boolean',
    default: true,
    label: 'Start with tab',
    description: 'Start the edge with a finger at the beginning of the span (otherwise start with a gap).',
  },
  depth: {
    type: 'length',
    optional: true,
    min: 0,
    label: 'Depth',
    description: 'Protrusion or notch depth perpendicular to the face (defaults to the face thickness).',
  },
}) {
  static id = 'fingerJoint';

  buildTool() {
    const faces = this.facesOf(this.values.face);
    if (faces.length !== 1) {
      throw new Error(`fingerJoint: pick exactly one planar edge face (got ${faces.length}).`);
    }

    const { frame, startPlane, span, thickness } = faceEdgeFrame(faces[0]);
    const depth = this.values.depth ?? thickness;
    if (!(depth > 0)) {
      throw new Error(`fingerJoint: depth must be positive, got ${depth}.`);
    }

    const { fingers, startWithTab } = this.values;
    const isRemove = this.getOperationMode() === 'remove';
    const pitch = span / fingers;
    const fingerWidth = pitch / 2;

    const nStart = isRemove ? -depth : -FINGER_OVERLAP;
    const nEnd = isRemove ? FINGER_OVERLAP : depth;
    const tStart = isRemove ? -FINGER_OVERLAP : 0;
    const tEnd = isRemove ? thickness + FINGER_OVERLAP : thickness;
    const tol = 1e-5;

    const tools = [];
    const startFaces = [];
    const endFaces = [];
    const sideFaces = [];

    for (let p = 0; p < fingers; p++) {
      const uStart = pitch * p + (startWithTab ? 0 : fingerWidth);
      const uEnd = uStart + fingerWidth;

      const localBox = this.occ(({ oc, track }) => {
        const p1 = new oc.gp_Pnt(uStart, nStart, tStart);
        const p2 = new oc.gp_Pnt(uEnd, nEnd, tEnd);
        const maker = new oc.BRepPrimAPI_MakeBox(p1, p2);
        return ShapeFactory.fromShape(track(maker.Shape()));
      });

      const allFaces = localBox.getSubShapes('face');
      const localStart = allFaces.filter((f) => Math.abs(f.getBoundingBox().minY - nStart) < tol);
      const localEnd = allFaces.filter((f) => Math.abs(f.getBoundingBox().maxY - nEnd) < tol);
      const localSide = allFaces.filter((f) => !localStart.includes(f) && !localEnd.includes(f));

      const placed = ShapeOps.transformTracking(localBox, frame, allFaces);
      localBox.dispose();

      for (const f of localStart) {
        const img = placed.images[allFaces.indexOf(f)];
        if (img) startFaces.push(img);
      }
      for (const f of localEnd) {
        const img = placed.images[allFaces.indexOf(f)];
        if (img) endFaces.push(img);
      }
      for (const f of localSide) {
        const img = placed.images[allFaces.indexOf(f)];
        if (img) sideFaces.push(img);
      }

      tools.push(placed.shape);
    }

    this.setBuckets({ startFaces, endFaces, sideFaces, startPlane });
    return tools;
  }
}

export const fingerJoint = defineFeature(FingerJoint, {
  label: 'Finger Joint',
  description: 'Add interlocking laser-cut fingers (or cut mating notches with .remove()) along a planar edge face.',
  group: 'create',
  operations: ['add', 'new', 'remove'],
  ghost: 'always',
  call: ['face', { fingers: 'fingers', startWithTab: 'startWithTab', depth: 'depth' }],
});
