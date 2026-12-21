/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Off macOS, Skink's UI should say "this computer", not "this Mac". The
// English catalog phrases this as "this Mac" throughout; every other
// compiled i18n catalog repeats the same phrase in its own language, with
// its own determiner and grammatical case, so each needs its own
// find/replace rather than one shared string. Apply the longer phrase
// before a shorter one it contains (tr, vi) so the shorter rule's
// replaceAll doesn't also match inside the longer phrase's own text.
export const DEVICE_WORDING = {
  "en.json": [["this Mac", "this computer"]],
  "de.json": [["diesem Mac", "diesem Computer"], ["diesen Mac", "diesen Computer"]],
  "es.json": [["este Mac", "este ordenador"]],
  "fr.json": [["ce Mac", "cet ordinateur"]],
  "hi.json": [["इस Mac", "इस कंप्यूटर"]],
  "id.json": [["Mac ini", "komputer ini"]],
  "it.json": [["questo Mac", "questo computer"]],
  "ja.json": [["このMac", "このパソコン"]],
  "ko.json": [["이 Mac", "이 컴퓨터"]],
  // Not the bare "Mac" in cronPicker.march (Malay abbreviates March as "Mac").
  "ms.json": [["Mac ini", "komputer ini"]],
  "nl.json": [["deze Mac", "deze computer"]],
  "pt.json": [["neste Mac", "neste computador"], ["deste Mac", "deste computador"]],
  "ru.json": [["на этом Mac", "на этом компьютере"], ["этот Mac", "этот компьютер"]],
  // Not "MacOS'ta" in settings.notifications.modal.macInstructions, genuinely macOS-only.
  "tr.json": [["bu Mac'ten", "bu bilgisayardan"], ["bu Mac'te", "bu bilgisayarda"]],
  "vi.json": [["máy Mac này", "máy tính này"], ["Mac này", "máy tính này"]],
  "zh-CN.json": [["这台 Mac 上", "这台电脑上"], ["这台 Mac。", "这台电脑。"]],
  "zh-TW.json": [["這台 Mac 上", "這台電腦上"], ["這台 Mac。", "這台電腦。"]],
};

function replace(source, before, after) {
  if (!source.includes(before)) throw new Error("Renderer changed: " + before);
  return source.replace(before, after);
}

// filename is the compiled catalog's basename, e.g. "es.json".
export function swapDeviceWording(code, filename) {
  const pairs = DEVICE_WORDING[filename];
  if (!pairs) return code;
  for (const [before, after] of pairs) code = replace(code, before, after).replaceAll(before, after);
  return code;
}
