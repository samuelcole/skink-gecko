import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEVICE_WORDING, swapDeviceWording } from './deviceWording.mjs';

const compiledDir = fileURLToPath(new URL('../../goose/ui/desktop/src/i18n/compiled/', import.meta.url));
const locales = readdirSync(compiledDir).filter(f => f.endsWith('.json'));
const DEVICE_KEYS = ['listening.disclaimer.what', 'onboarding.memory.note',
  'settings.listening.description', 'settings.memory.description'];

it('has a rule for every compiled locale catalog', () => {
  assert.deepEqual(locales.toSorted(), Object.keys(DEVICE_WORDING).toSorted());
});

for (const filename of locales) {
  it(`${filename}: removes every "Mac" device reference, leaving unrelated text untouched`, () => {
    const code = readFileSync(compiledDir + filename, 'utf8');
    const swapped = swapDeviceWording(code, filename);
    const before = JSON.parse(code);
    const after = JSON.parse(swapped);
    for (const [before_, after_] of DEVICE_WORDING[filename]) {
      assert.ok(code.includes(before_), `fixture missing ${JSON.stringify(before_)}; translations may have drifted`);
      assert.ok(!swapped.includes(before_), `still contains ${JSON.stringify(before_)}`);
      assert.ok(swapped.includes(after_), `missing replacement ${JSON.stringify(after_)}`);
    }
    // The whole point: no device-reference key may still name the Mac,
    // under any determiner or case the rules above didn't anticipate.
    for (const key of DEVICE_KEYS) {
      assert.ok(!after[key].includes('Mac'), `${key} still names the Mac: ${JSON.stringify(after[key])}`);
    }
    // Keys with no device reference, including ones that merely contain
    // "Mac" as a substring (ms's cronPicker.march, every locale's
    // *.checkingMachine/*.bestForMachine), must be byte-for-byte unchanged.
    for (const key of Object.keys(before)) {
      if (DEVICE_KEYS.includes(key)) continue;
      assert.equal(after[key], before[key], `unrelated key ${key} changed`);
    }
  });
}

it('leaves content unchanged for a file outside the device-wording map', () => {
  const code = '{"some.key":"no mention of the device here"}';
  assert.equal(swapDeviceWording(code, 'unknown.json'), code);
});
