import { it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEVICE_WORDING, FALLBACK_FILES, neutralFallbacks, swapDeviceWording, COMPUTER_WORDING, swapComputerWording, onThisComputerSource, localModelsDescriptionSource } from './deviceWording.mjs';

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

it('has a computer-wording rule for every compiled locale catalog', () => {
  assert.deepEqual(locales.toSorted(), Object.keys(COMPUTER_WORDING).toSorted());
});

for (const filename of locales) {
  for (const isMac of [false, true]) {
    it(`${filename}: swaps every "this computer" key to ${isMac ? 'Mac' : 'device'} wording, leaving unrelated text untouched (isMac=${isMac})`, () => {
      const code = readFileSync(compiledDir + filename, 'utf8');
      const before = JSON.parse(code);
      const swapped = swapComputerWording(code, filename, isMac);
      const after = JSON.parse(swapped);
      for (const [key, original, device, mac] of COMPUTER_WORDING[filename]) {
        assert.equal(before[key], original, `fixture for ${key} drifted from ${JSON.stringify(original)}`);
        assert.equal(after[key], isMac ? mac : device, `${key} did not get its ${isMac ? 'Mac' : 'device'} wording`);
      }
      // SKK-448 explicitly excludes goose's own "Keep your computer awake"
      // setting (which Skink hides): a key-scoped swap must leave it, and
      // every other key, byte-for-byte unchanged.
      const changed = new Set(COMPUTER_WORDING[filename].map(row => row[0]));
      for (const key of Object.keys(before)) {
        if (changed.has(key)) continue;
        assert.equal(after[key], before[key], `unrelated key ${key} changed`);
      }
    });
  }
}

it('leaves content unchanged for a computer-wording file outside the map', () => {
  const code = '{"some.key":"no mention of the computer here"}';
  assert.equal(swapComputerWording(code, 'unknown.json', false), code);
  assert.equal(swapComputerWording(code, 'unknown.json', true), code);
});

const desktopDir = fileURLToPath(new URL('../../goose/ui/desktop', import.meta.url));
// build.mjs builds ui/src/<path> in place of goose's src/<path> when it exists.
const overlayDir = fileURLToPath(new URL('../../ui', import.meta.url));
const built = file => existsSync(overlayDir + file) ? overlayDir + file : desktopDir + file;

for (const file of FALLBACK_FILES) {
  it(`${file}: English fallbacks say "this device", nothing else changes`, () => {
    const id = built(file);
    const code = readFileSync(id, 'utf8');
    assert.match(code, /this Mac/);
    const swapped = neutralFallbacks(code, id);
    assert.doesNotMatch(swapped, /this Mac/);
    assert.match(swapped, /this device/);
    assert.equal(swapped.replaceAll('this device', 'this Mac'), code);
  });
}

it('every goose component that falls back to "this Mac" is covered', () => {
  const skip = ['/src/components/settings/app/ListeningCard.tsx']; // build.mjs replaces it
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [`${dir}/${e.name}`] : []);
  const files = new Set([desktopDir, overlayDir].flatMap(root => walk(root + '/src').map(f => f.slice(root.length))));
  const found = [...files].filter(f => !f.includes('/i18n/') && readFileSync(built(f), 'utf8').includes('this Mac'));
  assert.deepEqual(found.toSorted(), [...FALLBACK_FILES, ...skip].toSorted());
});

it('leaves other components alone', () => {
  const code = "defaultMessage: 'on this Mac'";
  assert.equal(neutralFallbacks(code, '/src/components/Other.tsx'), code);
});

// goose's own loadMessages("en") returns {} (English renders straight from
// defaultMessage, never the compiled catalog), so these three components'
// "{modelName} on this computer" and SwitchModelModal's "...to your computer
// first..." need a direct source-level swap, not just the catalog fix above.
const ON_THIS_COMPUTER_FILES = [
  '/src/components/MessageList.tsx',
  '/src/components/settings/models/bottom_bar/ModelsBottomBar.tsx',
  '/src/components/onboarding/OnboardingSuccess.tsx',
];
const LOCAL_MODELS_DESCRIPTION_FILE = '/src/components/settings/models/subcomponents/SwitchModelModal.tsx';

for (const file of ON_THIS_COMPUTER_FILES) {
  for (const isMac of [false, true]) {
    it(`${file}: defaultMessage swaps "on this computer" to ${isMac ? 'Mac' : 'device'} wording`, () => {
      const code = readFileSync(desktopDir + file, 'utf8');
      assert.match(code, /defaultMessage: '\{modelName\} on this computer'/);
      const swapped = onThisComputerSource(code, isMac);
      assert.doesNotMatch(swapped, /on this computer/);
      assert.match(swapped, new RegExp(`on this ${isMac ? 'Mac' : 'device'}`));
      assert.equal(swapped.replace(`on this ${isMac ? 'Mac' : 'device'}`, 'on this computer'), code);
    });
  }
}

it(`${LOCAL_MODELS_DESCRIPTION_FILE}: defaultMessage swaps "to your computer first" on both platforms`, () => {
  const code = readFileSync(desktopDir + LOCAL_MODELS_DESCRIPTION_FILE, 'utf8');
  assert.match(code, /download a model to your computer first/);
  for (const isMac of [false, true]) {
    const swapped = localModelsDescriptionSource(code, isMac);
    assert.doesNotMatch(swapped, /to your computer first/);
    assert.match(swapped, new RegExp(`to your ${isMac ? 'Mac' : 'device'} first`));
    assert.equal(swapped.replace(`to your ${isMac ? 'Mac' : 'device'} first`, 'to your computer first'), code);
  }
});

for (const file of ['/src/skink/otari/OtariConnect.tsx', '/src/skink/otari/OtariSettingsCard.tsx']) {
  it(`${file}: the shipped overlay's English fallbacks never say "this computer"`, () => {
    const code = readFileSync(overlayDir + file, 'utf8');
    const messages = [...code.matchAll(/defaultMessage:\s*(`[^`]*`|'[^']*'|"[^"]*")/g)].map(m => m[1]);
    assert.ok(messages.length > 0);
    for (const message of messages) assert.doesNotMatch(message, /computer/, message);
    assert.match(code, /\$\{mac \? 'Mac' : 'device'\}/);
  });
}

it('every goose/overlay file still saying "{modelName} on this computer" or "to your computer first" is covered', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [`${dir}/${e.name}`] : []);
  const files = new Set([desktopDir, overlayDir].flatMap(root => walk(root + '/src').map(f => f.slice(root.length))));
  const found = [...files].filter(f => {
    const code = readFileSync(built(f), 'utf8');
    return code.includes("{modelName} on this computer") || code.includes("download a model to your computer first");
  });
  assert.deepEqual(found.toSorted(), [...ON_THIS_COMPUTER_FILES, LOCAL_MODELS_DESCRIPTION_FILE].toSorted());
});
