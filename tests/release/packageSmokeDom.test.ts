import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { selectOptionExpression } from '../../scripts/package-smoke-dom.mjs';

describe('packaged smoke select resolution', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it('selects an exact aria-labeled option and dispatches change', () => {
    document.body.innerHTML = `<select aria-label="Local projects"><option value="one">One</option><option value="two">Two</option></select>`;
    const select = document.querySelector('select')!;
    const changed = vi.fn();
    select.addEventListener('change', changed);

    expect(run(selectOptionExpression('Local projects', 'Two'))).toBe('two');
    expect(select.value).toBe('two');
    expect(changed).toHaveBeenCalledOnce();
  });

  it('resolves a select through its associated visible label', () => {
    document.body.innerHTML = `<label for="parcel-link">Linked parcel (optional)</label><select id="parcel-link"><option value="">None</option><option value="parcel-1">USGS acceptance parcel</option></select>`;

    expect(
      run(selectOptionExpression('Linked parcel (optional)', 'USGS acceptance parcel')),
    ).toBe('parcel-1');
    expect((document.querySelector('select') as HTMLSelectElement).value).toBe('parcel-1');
  });

  it('rejects a missing labeled select before reading options', () => {
    expect(() => run(selectOptionExpression('Linked record', 'Observation'))).toThrow(
      'Select not found: Linked record',
    );
  });

  it('rejects a missing option with a classified message', () => {
    document.body.innerHTML = `<select aria-label="Linked record"><option>None</option></select>`;
    expect(() => run(selectOptionExpression('Linked record', 'Observation'))).toThrow(
      'Option not found: Observation',
    );
  });

  it.each(['installer-lifecycle.mjs', 'package-usgs-smoke.mjs'])(
    'keeps %s wired to the tested label-aware selector',
    (script) => {
      const source = readFileSync(path.join(process.cwd(), 'scripts', script), 'utf8');

      expect(source).toContain("from './package-smoke-dom.mjs'");
      expect(source).toContain('selectOptionExpression(label, text)');
    },
  );

  it.each(['installer-lifecycle.mjs', 'package-field-workspace-smoke.mjs'])(
    'waits for the real orthographic edit controls before mutating in %s',
    (script) => {
      const source = readFileSync(path.join(process.cwd(), 'scripts', script), 'utf8');

      expect(source).toContain('enterOrthographicParcelEdit');
      expect(source).toContain('input instanceof HTMLInputElement && !input.disabled');
    },
  );
});

function run(expression: string) {
  return Function(`return ${expression}`)();
}
