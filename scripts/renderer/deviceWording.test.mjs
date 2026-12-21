import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEVICE_WORDING, swapDeviceWording } from './deviceWording.mjs';

const compiledDir = fileURLToPath(new URL('../../goose/ui/desktop/src/i18n/compiled/', import.meta.url));
const locales = readdirSync(compiledDir).filter(f => f.endsWith('.json'));
const DEVICE_KEYS = ['listening.disclaimer.what', 'onboarding.memory.note',
  'settings.listening.description', 'settings.memory.description'];
// Keys that legitimately name the Mac for reasons other than device wording:
// ms abbreviates March as "Mac"; macInstructions (only tr's matches, with
// "MacOS'ta") is about macOS itself. A new key naming the Mac outside this list and DEVICE_KEYS is
// a future device reference the rules above don't know about yet.
const KNOWN_EXCEPTIONS = ['cronPicker.march', 'settings.notifications.modal.macInstructions'];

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

  it(`${filename}: every key naming the Mac is either covered or a known exception`, () => {
    const before = JSON.parse(readFileSync(compiledDir + filename, 'utf8'));
    for (const [key, value] of Object.entries(before)) {
      if (typeof value !== 'string' || !/\bMac\b/.test(value)) continue;
      assert.ok(DEVICE_KEYS.includes(key) || KNOWN_EXCEPTIONS.includes(key),
        `${key} names the Mac but is neither a device-wording key nor a known exception: ${JSON.stringify(value)}`);
    }
  });
}

it('leaves content unchanged for a file outside the device-wording map', () => {
  const code = '{"some.key":"no mention of the device here"}';
  assert.equal(swapDeviceWording(code, 'unknown.json'), code);
});
