/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Off macOS, Skink's UI should say "this device", not "this Mac". The
// English catalog phrases this as "this Mac" throughout; every other
// compiled i18n catalog repeats the same phrase in its own language, with
// its own determiner, gender and grammatical case, so each needs its own
// find/replace rather than one shared string. Apply the longer phrase
// before a shorter one it contains (tr, vi) so the shorter rule's
// replaceAll doesn't also match inside the longer phrase's own text.
export const DEVICE_WORDING = {
  "en.json": [["this Mac", "this device"]],
  "de.json": [["diesem Mac", "diesem Gerät"], ["diesen Mac", "dieses Gerät"]],
  "es.json": [["este Mac", "este dispositivo"]],
  "fr.json": [["ce Mac", "cet appareil"]],
  "hi.json": [["इस Mac", "इस डिवाइस"]],
  "id.json": [["Mac ini", "perangkat ini"]],
  "it.json": [["questo Mac", "questo dispositivo"]],
  "ja.json": [["このMac", "このデバイス"]],
  "ko.json": [["이 Mac", "이 기기"]],
  // Not the bare "Mac" in cronPicker.march (Malay abbreviates March as "Mac").
  "ms.json": [["Mac ini", "peranti ini"]],
  "nl.json": [["deze Mac", "dit apparaat"]],
  "pt.json": [["neste Mac", "neste dispositivo"], ["deste Mac", "deste dispositivo"]],
  "ru.json": [["на этом Mac", "на этом устройстве"], ["этот Mac", "это устройство"]],
  // Not "MacOS'ta" in settings.notifications.modal.macInstructions, genuinely macOS-only.
  "tr.json": [["bu Mac'ten", "bu cihazdan"], ["bu Mac'te", "bu cihazda"]],
  "vi.json": [["máy Mac này", "thiết bị này"], ["Mac này", "thiết bị này"]],
  "zh-CN.json": [["这台 Mac 上", "这台设备上"], ["这台 Mac。", "这台设备。"]],
  "zh-TW.json": [["這台 Mac 上", "這台裝置上"], ["這台 Mac。", "這台裝置。"]],
};

function replace(source, before, after) {
  if (!source.includes(before)) throw new Error("Renderer changed: " + before);
  return source.replace(before, after);
}

// The goose components' English defaultMessage fallbacks for the same
// keys, which say "this Mac" on every system. The catalogs always carry
// these keys, so they show only if a catalog loses one; then they say
// "this device". ListeningCard.tsx is left out: build.mjs replaces it.
export const FALLBACK_FILES = [
  "/src/components/settings/app/MemoryCard.tsx",
  "/src/components/onboarding/MemoryQuestion.tsx",
  "/src/skink/listening/ListeningDisclaimer.tsx",
];

export function neutralFallbacks(code, id) {
  if (!FALLBACK_FILES.some(file => id.endsWith(file))) return code;
  return replace(code, "this Mac", "this device").replaceAll("this Mac", "this device");
}

// filename is the compiled catalog's basename, e.g. "es.json".
export function swapDeviceWording(code, filename) {
  const pairs = DEVICE_WORDING[filename];
  if (!pairs) return code;
  for (const [before, after] of pairs) code = replace(code, before, after).replaceAll(before, after);
  return code;
}
