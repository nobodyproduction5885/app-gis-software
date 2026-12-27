import { describe, expect, it } from 'vitest';
import { exportOperationalGeoJson } from '../../src/domain/operationalGeoJson';
import {
  prepareOperationalExportSnapshot,
  type OperationalExportBinding,
} from '../../src/domain/operationalExportSnapshot';
import { createOperationalProjectFixture, PROJECT_UTM_15N } from '../helpers/operationalFixture';
import { CORRECTION_TIME } from '../helpers/operationalReviewCorrectionFixture';
const project = createOperationalProjectFixture();
const binding: OperationalExportBinding = {
  projectId: project.id,
  projectSessionGeneration: 1,
  contentRevision: 7,
  exportTarget: 'project-crs',
  exportScope: 'selected-layer',
  selectedLayerId: project.operationalFeatureLayers[0].id,
  selectedFeatureId: project.operationalFeatures[0].id,
  markedFeatureIds: ['a', 'b'],
};
function exported() {
  return exportOperationalGeoJson({
    layers: project.operationalFeatureLayers,
    features: project.operationalFeatures,
    projectCrs: PROJECT_UTM_15N,
    target: 'project-crs',
    generatedAt: CORRECTION_TIME,
    sourceProjectUpdatedAt: project.updatedAt,
    filename: 'synthetic.geojson',
  });
}
describe('explicit one-shot export snapshot invalidation', () => {
  it('exports deliberately shared immutable bytes once per browser/native destination', () => {
    const source = exported();
    const snapshot = prepareOperationalExportSnapshot(binding, source);
    source.bytes.fill(0);
    const browser = snapshot.consume(binding, 'browser');
    const expected = browser.bytes.slice();
    browser.bytes.fill(0);
    const native = snapshot.consume({ ...binding, markedFeatureIds: ['b', 'a'] }, 'native');
    expect(native.bytes).toEqual(expected);
    expect(snapshot.canConsume(binding, 'browser')).toBe(false);
    expect(() => snapshot.consume(binding, 'native')).toThrow(/already consumed/);
    const metadata = JSON.parse(new TextDecoder().decode(native.bytes)).ltw;
    expect(metadata.generatedAt).toBe(CORRECTION_TIME);
    expect(metadata.sourceProjectUpdatedAt).toBe(project.updatedAt);
  });
  it.each([
    { projectId: 'another' },
    { projectSessionGeneration: 2 },
    { contentRevision: 8 },
    { exportTarget: 'wgs84' },
    { exportScope: 'selected-feature' },
    { selectedLayerId: 'another-layer' },
    { selectedFeatureId: 'another-feature' },
    { markedFeatureIds: ['a'] },
  ])('cannot cross binding change %j, including unchanged project updatedAt', (change) => {
    const snapshot = prepareOperationalExportSnapshot(binding, exported());
    snapshot.consume(binding, 'browser');
    expect(() => snapshot.consume({ ...binding, ...change }, 'native')).toThrow(/Prepare a new/);
    expect(() => snapshot.consume(binding, 'native')).toThrow(/Prepare a new/);
  });
  it('invalidates immediately when the owner observes a binding transition or closes the session', () => {
    const snapshot = prepareOperationalExportSnapshot(binding, exported());
    snapshot.invalidate();
    expect(snapshot.canConsume(binding, 'browser')).toBe(false);
    expect(() => snapshot.consume(binding, 'native')).toThrow();
  });
});
