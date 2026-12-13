import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('StarUML project contains the Coffee Shop use cases and has no dangling references', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const project = JSON.parse(await readFile(path.join(root, 'docs/diagrams/use-cases.mdj'), 'utf8'));
  const ids = new Set(); const refs = []; const types = []; const objects = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node._type) { types.push(node._type); objects.push(node); }
    if (node._id) { assert.equal(ids.has(node._id), false, `Duplicate StarUML object ID ${node._id}`); ids.add(node._id); }
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref') refs.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    }
  }
  walk(project);
  assert.equal(project.name, 'Coffee Shop Resource System');
  assert.equal(types.filter((type) => type === 'UMLActor').length, 3);
  assert.equal(types.filter((type) => type === 'UMLUseCase').length, 8);
  assert.equal(types.filter((type) => type === 'UMLAssociation').length, 11);
  assert.equal(types.filter((type) => type === 'UMLInclude').length, 7);
  const diagram = objects.find((item) => item._type === 'UMLUseCaseDiagram');
  assert.equal(diagram.ownedViews.length, 30);
  const cases = diagram.ownedViews.filter((view) => view._type === 'UMLUseCaseView');
  assert.equal(cases.every((view) => view.left >= 250 && view.top >= 55 && view.left + view.width <= 950 && view.top + view.height <= 705), true);
  assert.deepEqual([...new Set(refs.filter((ref) => !ids.has(ref)))], []);
});
