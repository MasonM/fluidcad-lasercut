import assert from 'node:assert/strict';
import { afterEach, before, beforeEach } from 'node:test';
import { createParamRegistry, init } from 'fluidcad';

let enginePromise = null;
let engine = null;
let activeScene = null;

export async function getEngine() {
  if (!enginePromise) {
    enginePromise = init({ unit: 'mm' }).then((e) => {
      engine = e;
      return e;
    });
  }
  return enginePromise;
}

/**
 * Mirrors FluidCAD's `setupOC()` helper: ensures OpenCascade is initialized,
 * starts a fresh part or assembly scene before each test, and disposes it after.
 */
export function setupOC({ assembly = false } = {}) {
  before(async () => {
    await getEngine();
  });

  beforeEach(() => {
    activeScene = assembly ? engine.startAssemblyScene() : engine.startScene();
    engine.setCurrentFile('');
    createParamRegistry();
  });

  afterEach(() => {
    if (activeScene) {
      engine.disposeScene(activeScene);
      activeScene = null;
    }
  });
}

export function currentEngine() {
  assert.ok(engine, 'FluidCAD engine not initialized — call setupOC() in describe()');
  return engine;
}

export function currentScene() {
  assert.ok(activeScene, 'No active FluidCAD scene — call setupOC() in describe()');
  return activeScene;
}

/** Render the active scene and assert there are no per-object build errors. */
export function render() {
  const scene = currentScene();
  if (typeof scene.materializeLeftoverDefinitions === 'function') {
    scene.materializeLeftoverDefinitions();
  }
  engine.renderScene(scene);

  const errors = [];
  for (const obj of scene.getAllSceneObjects()) {
    const rendered = scene.getRenderedObject(obj);
    if (rendered?.hasError) {
      errors.push(`${rendered.name}: ${rendered.errorMessage}`);
    }
  }
  assert.deepEqual(errors, [], `Scene build errors: ${errors.join('; ')}`);
  return scene;
}

/** Collect every visible rendered solid's shapeId in the active scene. */
export function renderedSolidIds(scene = currentScene()) {
  const ids = [];
  for (const obj of scene.getAllSceneObjects()) {
    if (obj.isContainer()) continue;
    const rendered = scene.getRenderedObject(obj);
    if (!rendered || !rendered.visible) continue;
    for (const shape of rendered.sceneShapes) {
      if (shape.shapeType === 'solid' && !shape.isMetaShape && !shape.isGuide) {
        ids.push(shape.shapeId);
      }
    }
  }
  return ids;
}

/** Assert the scene validates cleanly via FluidCAD's kernel validator. */
export function assertValidScene(scene = currentScene(), expectedChecked) {
  const outcome = engine.validate(scene);
  assert.equal(outcome.kind, 'report');
  assert.equal(
    outcome.report.ok,
    true,
    `Validation findings: ${JSON.stringify(outcome.report.findings)}`,
  );
  if (expectedChecked !== undefined) {
    assert.equal(outcome.report.checked, expectedChecked);
  }
  return outcome.report;
}

/** Return ShapeProperties for the sole rendered solid in a part scene. */
export function singleSolidProps(scene = currentScene()) {
  const ids = renderedSolidIds(scene);
  assert.equal(ids.length, 1, `Expected 1 rendered solid, got ${ids.length}`);
  const props = engine.getShapeProperties(scene, ids[0]);
  assert.ok(props, 'Expected shape properties for solid');
  return props;
}

export function assertClose(actual, expected, tol = 0.05, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected} ± ${tol}, got ${actual}`,
  );
}

/**
 * Export the current FluidCAD assembly or part scene as a flat top-view SVG
 * carrying `<metadata id="fluidcad-export-metadata">` (the exact input format
 * emitted by `fluidcad export svg --plane top --flat`).
 */
export function exportCurrentFlatSvg(name = 'test') {
  const scene = render();
  const assemblyOutcome = engine.exportAssembly(scene, {
    name,
    format: 'svg',
    plane: 'top',
    flat: true,
  });
  if (assemblyOutcome.ok) {
    return typeof assemblyOutcome.data === 'string'
      ? assemblyOutcome.data
      : Buffer.from(assemblyOutcome.data).toString('utf8');
  }
  const shapeIds = renderedSolidIds(scene);
  assert.ok(shapeIds.length > 0, `Expected rendered solids to export (assembly refusal: ${assemblyOutcome.reason})`);
  const shapesOutcome = engine.exportShapes(scene, shapeIds, {
    format: 'svg',
    plane: 'top',
  });
  return typeof shapesOutcome.data === 'string'
    ? shapesOutcome.data
    : Buffer.from(shapesOutcome.data).toString('utf8');
}
