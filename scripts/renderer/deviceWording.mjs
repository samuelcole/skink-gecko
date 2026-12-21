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

// Unlike "this Mac" above, the model/Otari/local-inference strings (SKK-448)
// never differed by OS: every catalog says "this computer" on every system.
// So this runs on every platform, not only off macOS, picking the Mac or
// device variant per key. It's scoped to one catalog key's own "key":
// "value" line, not a bare phrase: "computer"/"device" words also appear in
// catalog entries this issue leaves alone (goose's own "Keep your computer
// awake" setting, which Skink hides), and a key-scoped match can't reach
// those by accident the way a whole-file phrase swap could.
export const COMPUTER_WORDING = {
  "en.json": [
    ["messageList.onThisComputer", "{modelName} on this computer", "{modelName} on this device", "{modelName} on this Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} on this computer", "{modelName} on this device", "{modelName} on this Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} on this computer", "{modelName} on this device", "{modelName} on this Mac"],
    ["otariConnect.foundLocal", "Your chats stay on this computer.", "Your chats stay on this device.", "Your chats stay on this Mac."],
    ["otariConnect.insecure", "Use an https:// address. Plain http:// only works for this computer.", "Use an https:// address. Plain http:// only works for this device.", "Use an https:// address. Plain http:// only works for this Mac."],
    ["otariSettings.description", "Sign in to otari.ai, or use Otari on this computer.", "Sign in to otari.ai, or use Otari on this device.", "Sign in to otari.ai, or use Otari on this Mac."],
    ["switchModelModal.localModelsDescription", "To use local inference, you need to download a model to your computer first. Go to Settings → Models to manage local models.", "To use local inference, you need to download a model to your device first. Go to Settings → Models to manage local models.", "To use local inference, you need to download a model to your Mac first. Go to Settings → Models to manage local models."],
  ],
  "de.json": [
    ["messageList.onThisComputer", "{modelName} auf diesem Computer", "{modelName} auf diesem Gerät", "{modelName} auf diesem Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} auf diesem Computer", "{modelName} auf diesem Gerät", "{modelName} auf diesem Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} auf diesem Computer", "{modelName} auf diesem Gerät", "{modelName} auf diesem Mac"],
    ["otariConnect.foundLocal", "Deine Chats bleiben auf diesem Computer.", "Deine Chats bleiben auf diesem Gerät.", "Deine Chats bleiben auf diesem Mac."],
    ["otariConnect.insecure", "Verwende eine https://-Adresse. Einfaches http:// funktioniert nur für diesen Computer.", "Verwende eine https://-Adresse. Einfaches http:// funktioniert nur für dieses Gerät.", "Verwende eine https://-Adresse. Einfaches http:// funktioniert nur für diesen Mac."],
    ["otariSettings.description", "Melde dich bei otari.ai an oder nutze Otari auf diesem Computer.", "Melde dich bei otari.ai an oder nutze Otari auf diesem Gerät.", "Melde dich bei otari.ai an oder nutze Otari auf diesem Mac."],
    ["switchModelModal.localModelsDescription", "Um lokale Inferenz zu nutzen, müssen Sie zunächst ein Modell auf Ihren Computer herunterladen. Gehen Sie zu Einstellungen → Modelle, um lokale Modelle zu verwalten.", "Um lokale Inferenz zu nutzen, müssen Sie zunächst ein Modell auf Ihr Gerät herunterladen. Gehen Sie zu Einstellungen → Modelle, um lokale Modelle zu verwalten.", "Um lokale Inferenz zu nutzen, müssen Sie zunächst ein Modell auf Ihren Mac herunterladen. Gehen Sie zu Einstellungen → Modelle, um lokale Modelle zu verwalten."],
  ],
  "es.json": [
    ["messageList.onThisComputer", "{modelName} en este ordenador", "{modelName} en este dispositivo", "{modelName} en este Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} en este ordenador", "{modelName} en este dispositivo", "{modelName} en este Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} en este ordenador", "{modelName} en este dispositivo", "{modelName} en este Mac"],
    ["otariConnect.foundLocal", "Tus chats se quedan en este ordenador.", "Tus chats se quedan en este dispositivo.", "Tus chats se quedan en este Mac."],
    ["otariConnect.insecure", "Usa una dirección https://. http:// sin cifrar solo funciona para este ordenador.", "Usa una dirección https://. http:// sin cifrar solo funciona para este dispositivo.", "Usa una dirección https://. http:// sin cifrar solo funciona para este Mac."],
    ["otariSettings.description", "Inicia sesión en otari.ai o usa Otari en este ordenador.", "Inicia sesión en otari.ai o usa Otari en este dispositivo.", "Inicia sesión en otari.ai o usa Otari en este Mac."],
    ["switchModelModal.localModelsDescription", "Para usar inferencia local, primero debes descargar un modelo a tu computadora. Ve a Ajustes → Modelos para gestionar los modelos locales.", "Para usar inferencia local, primero debes descargar un modelo a tu dispositivo. Ve a Ajustes → Modelos para gestionar los modelos locales.", "Para usar inferencia local, primero debes descargar un modelo a tu Mac. Ve a Ajustes → Modelos para gestionar los modelos locales."],
  ],
  "fr.json": [
    ["messageList.onThisComputer", "{modelName} sur cet ordinateur", "{modelName} sur cet appareil", "{modelName} sur ce Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} sur cet ordinateur", "{modelName} sur cet appareil", "{modelName} sur ce Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} sur cet ordinateur", "{modelName} sur cet appareil", "{modelName} sur ce Mac"],
    ["otariConnect.foundLocal", "Vos conversations restent sur cet ordinateur.", "Vos conversations restent sur cet appareil.", "Vos conversations restent sur ce Mac."],
    ["otariConnect.insecure", "Utilisez une adresse https://. http:// simple ne fonctionne que pour cet ordinateur.", "Utilisez une adresse https://. http:// simple ne fonctionne que pour cet appareil.", "Utilisez une adresse https://. http:// simple ne fonctionne que pour ce Mac."],
    ["otariSettings.description", "Connectez-vous à otari.ai ou utilisez Otari sur cet ordinateur.", "Connectez-vous à otari.ai ou utilisez Otari sur cet appareil.", "Connectez-vous à otari.ai ou utilisez Otari sur ce Mac."],
    ["switchModelModal.localModelsDescription", "Pour utiliser l'inférence locale, vous devez d'abord télécharger un modèle sur votre ordinateur. Allez dans Paramètres → Modèles pour gérer les modèles locaux.", "Pour utiliser l'inférence locale, vous devez d'abord télécharger un modèle sur votre appareil. Allez dans Paramètres → Modèles pour gérer les modèles locaux.", "Pour utiliser l'inférence locale, vous devez d'abord télécharger un modèle sur votre Mac. Allez dans Paramètres → Modèles pour gérer les modèles locaux."],
  ],
  "hi.json": [
    ["messageList.onThisComputer", "इस कंप्यूटर पर {modelName}", "इस डिवाइस पर {modelName}", "इस Mac पर {modelName}"],
    ["modelsBottomBar.onThisComputer", "इस कंप्यूटर पर {modelName}", "इस डिवाइस पर {modelName}", "इस Mac पर {modelName}"],
    ["onboardingSuccess.onThisComputer", "इस कंप्यूटर पर {modelName}", "इस डिवाइस पर {modelName}", "इस Mac पर {modelName}"],
    ["otariConnect.foundLocal", "आपकी चैट इसी कंप्यूटर पर रहती हैं।", "आपकी चैट इस डिवाइस पर रहती हैं।", "आपकी चैट इस Mac पर रहती हैं।"],
    ["otariConnect.insecure", "https:// पता इस्तेमाल करें। सादा http:// केवल इस कंप्यूटर के लिए काम करता है।", "https:// पता इस्तेमाल करें। सादा http:// केवल इस डिवाइस के लिए काम करता है।", "https:// पता इस्तेमाल करें। सादा http:// केवल इस Mac के लिए काम करता है।"],
    ["otariSettings.description", "otari.ai में साइन इन करें, या इस कंप्यूटर पर Otari इस्तेमाल करें।", "otari.ai में साइन इन करें, या इस डिवाइस पर Otari इस्तेमाल करें।", "otari.ai में साइन इन करें, या इस Mac पर Otari इस्तेमाल करें।"],
    ["switchModelModal.localModelsDescription", "स्थानीय अनुमान का उपयोग करने के लिए, आपको पहले अपने कंप्यूटर पर एक मॉडल डाउनलोड करना होगा। स्थानीय मॉडल प्रबंधित करने के लिए Settings → मॉडल पर जाएं।", "स्थानीय अनुमान का उपयोग करने के लिए, आपको पहले अपने डिवाइस पर एक मॉडल डाउनलोड करना होगा। स्थानीय मॉडल प्रबंधित करने के लिए Settings → मॉडल पर जाएं।", "स्थानीय अनुमान का उपयोग करने के लिए, आपको पहले अपने Mac पर एक मॉडल डाउनलोड करना होगा। स्थानीय मॉडल प्रबंधित करने के लिए Settings → मॉडल पर जाएं।"],
  ],
  "id.json": [
    ["messageList.onThisComputer", "{modelName} di komputer ini", "{modelName} di perangkat ini", "{modelName} di Mac ini"],
    ["modelsBottomBar.onThisComputer", "{modelName} di komputer ini", "{modelName} di perangkat ini", "{modelName} di Mac ini"],
    ["onboardingSuccess.onThisComputer", "{modelName} di komputer ini", "{modelName} di perangkat ini", "{modelName} di Mac ini"],
    ["otariConnect.foundLocal", "Obrolan Anda tetap di komputer ini.", "Obrolan Anda tetap di perangkat ini.", "Obrolan Anda tetap di Mac ini."],
    ["otariConnect.insecure", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk komputer ini.", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk perangkat ini.", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk Mac ini."],
    ["otariSettings.description", "Masuk ke otari.ai, atau gunakan Otari di komputer ini.", "Masuk ke otari.ai, atau gunakan Otari di perangkat ini.", "Masuk ke otari.ai, atau gunakan Otari di Mac ini."],
    ["switchModelModal.localModelsDescription", "Untuk menggunakan inferensi lokal, Anda perlu mengunduh model ke komputer Anda terlebih dahulu. Buka Pengaturan → Model untuk mengelola model lokal.", "Untuk menggunakan inferensi lokal, Anda perlu mengunduh model ke perangkat Anda terlebih dahulu. Buka Pengaturan → Model untuk mengelola model lokal.", "Untuk menggunakan inferensi lokal, Anda perlu mengunduh model ke Mac Anda terlebih dahulu. Buka Pengaturan → Model untuk mengelola model lokal."],
  ],
  "it.json": [
    ["messageList.onThisComputer", "{modelName} su questo computer", "{modelName} su questo dispositivo", "{modelName} su questo Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} su questo computer", "{modelName} su questo dispositivo", "{modelName} su questo Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} su questo computer", "{modelName} su questo dispositivo", "{modelName} su questo Mac"],
    ["otariConnect.foundLocal", "Le tue chat restano su questo computer.", "Le tue chat restano su questo dispositivo.", "Le tue chat restano su questo Mac."],
    ["otariConnect.insecure", "Usa un indirizzo https://. Il semplice http:// funziona solo per questo computer.", "Usa un indirizzo https://. Il semplice http:// funziona solo per questo dispositivo.", "Usa un indirizzo https://. Il semplice http:// funziona solo per questo Mac."],
    ["otariSettings.description", "Accedi a otari.ai o usa Otari su questo computer.", "Accedi a otari.ai o usa Otari su questo dispositivo.", "Accedi a otari.ai o usa Otari su questo Mac."],
    ["switchModelModal.localModelsDescription", "Per usare l'inferenza locale, devi prima scaricare un modello sul tuo computer. Vai a Impostazioni → Modelli per gestire i modelli locali.", "Per usare l'inferenza locale, devi prima scaricare un modello sul tuo dispositivo. Vai a Impostazioni → Modelli per gestire i modelli locali.", "Per usare l'inferenza locale, devi prima scaricare un modello sul tuo Mac. Vai a Impostazioni → Modelli per gestire i modelli locali."],
  ],
  "ja.json": [
    ["messageList.onThisComputer", "このコンピューター上の {modelName}", "このデバイス上の {modelName}", "このMac上の {modelName}"],
    ["modelsBottomBar.onThisComputer", "このコンピューター上の {modelName}", "このデバイス上の {modelName}", "このMac上の {modelName}"],
    ["onboardingSuccess.onThisComputer", "このコンピューター上の {modelName}", "このデバイス上の {modelName}", "このMac上の {modelName}"],
    ["otariConnect.foundLocal", "チャットはこのコンピューターに残ります。", "チャットはこのデバイスに残ります。", "チャットはこのMacに残ります。"],
    ["otariConnect.insecure", "https:// のアドレスを使ってください。暗号化されない http:// はこのコンピューターでのみ使えます。", "https:// のアドレスを使ってください。暗号化されない http:// はこのデバイスでのみ使えます。", "https:// のアドレスを使ってください。暗号化されない http:// はこのMacでのみ使えます。"],
    ["otariSettings.description", "otari.ai にサインインするか、このコンピューターの Otari を使います。", "otari.ai にサインインするか、このデバイスの Otari を使います。", "otari.ai にサインインするか、このMacの Otari を使います。"],
    ["switchModelModal.localModelsDescription", "ローカル推論を使用するには、先にモデルをコンピューターにダウンロードする必要があります。設定 → モデルでローカルモデルを管理できます。", "ローカル推論を使用するには、先にモデルをデバイスにダウンロードする必要があります。設定 → モデルでローカルモデルを管理できます。", "ローカル推論を使用するには、先にモデルをMacにダウンロードする必要があります。設定 → モデルでローカルモデルを管理できます。"],
  ],
  "ko.json": [
    ["messageList.onThisComputer", "이 컴퓨터의 {modelName}", "이 기기의 {modelName}", "이 Mac의 {modelName}"],
    ["modelsBottomBar.onThisComputer", "이 컴퓨터의 {modelName}", "이 기기의 {modelName}", "이 Mac의 {modelName}"],
    ["onboardingSuccess.onThisComputer", "이 컴퓨터의 {modelName}", "이 기기의 {modelName}", "이 Mac의 {modelName}"],
    ["otariConnect.foundLocal", "채팅은 이 컴퓨터에 남습니다.", "채팅은 이 기기에 남습니다.", "채팅은 이 Mac에 남습니다."],
    ["otariConnect.insecure", "https:// 주소를 사용하세요. 일반 http://는 이 컴퓨터에서만 작동합니다.", "https:// 주소를 사용하세요. 일반 http://는 이 기기에서만 작동합니다.", "https:// 주소를 사용하세요. 일반 http://는 이 Mac에서만 작동합니다."],
    ["otariSettings.description", "otari.ai에 로그인하거나 이 컴퓨터의 Otari를 사용하세요.", "otari.ai에 로그인하거나 이 기기의 Otari를 사용하세요.", "otari.ai에 로그인하거나 이 Mac의 Otari를 사용하세요."],
    ["switchModelModal.localModelsDescription", "로컬 추론을 사용하려면 먼저 모델을 컴퓨터에 다운로드해야 합니다. 로컬 모델을 관리하려면 설정 → 모델로 이동하세요.", "로컬 추론을 사용하려면 먼저 모델을 기기에 다운로드해야 합니다. 로컬 모델을 관리하려면 설정 → 모델로 이동하세요.", "로컬 추론을 사용하려면 먼저 모델을 Mac에 다운로드해야 합니다. 로컬 모델을 관리하려면 설정 → 모델로 이동하세요."],
  ],
  "ms.json": [
    ["messageList.onThisComputer", "{modelName} pada komputer ini", "{modelName} pada peranti ini", "{modelName} pada Mac ini"],
    ["modelsBottomBar.onThisComputer", "{modelName} pada komputer ini", "{modelName} pada peranti ini", "{modelName} pada Mac ini"],
    ["onboardingSuccess.onThisComputer", "{modelName} pada komputer ini", "{modelName} pada peranti ini", "{modelName} pada Mac ini"],
    ["otariConnect.foundLocal", "Sembang anda kekal pada komputer ini.", "Sembang anda kekal pada peranti ini.", "Sembang anda kekal pada Mac ini."],
    ["otariConnect.insecure", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk komputer ini.", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk peranti ini.", "Gunakan alamat https://. http:// biasa hanya berfungsi untuk Mac ini."],
    ["otariSettings.description", "Log masuk ke otari.ai, atau gunakan Otari pada komputer ini.", "Log masuk ke otari.ai, atau gunakan Otari pada peranti ini.", "Log masuk ke otari.ai, atau gunakan Otari pada Mac ini."],
    ["switchModelModal.localModelsDescription", "Untuk menggunakan inferens setempat, anda perlu memuat turun model ke komputer anda terlebih dahulu. Pergi ke Tetapan → Model untuk mengurus model setempat.", "Untuk menggunakan inferens setempat, anda perlu memuat turun model ke peranti anda terlebih dahulu. Pergi ke Tetapan → Model untuk mengurus model setempat.", "Untuk menggunakan inferens setempat, anda perlu memuat turun model ke Mac anda terlebih dahulu. Pergi ke Tetapan → Model untuk mengurus model setempat."],
  ],
  "nl.json": [
    ["messageList.onThisComputer", "{modelName} op deze computer", "{modelName} op dit apparaat", "{modelName} op deze Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} op deze computer", "{modelName} op dit apparaat", "{modelName} op deze Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} op deze computer", "{modelName} op dit apparaat", "{modelName} op deze Mac"],
    ["otariConnect.foundLocal", "Je chats blijven op deze computer.", "Je chats blijven op dit apparaat.", "Je chats blijven op deze Mac."],
    ["otariConnect.insecure", "Gebruik een https://-adres. Gewoon http:// werkt alleen voor deze computer.", "Gebruik een https://-adres. Gewoon http:// werkt alleen voor dit apparaat.", "Gebruik een https://-adres. Gewoon http:// werkt alleen voor deze Mac."],
    ["otariSettings.description", "Log in bij otari.ai, of gebruik Otari op deze computer.", "Log in bij otari.ai, of gebruik Otari op dit apparaat.", "Log in bij otari.ai, of gebruik Otari op deze Mac."],
    ["switchModelModal.localModelsDescription", "Om lokaal te werken moet je eerst een model naar je computer downloaden. Ga naar Instellingen → Modellen om lokale modellen te beheren.", "Om lokaal te werken moet je eerst een model naar je apparaat downloaden. Ga naar Instellingen → Modellen om lokale modellen te beheren.", "Om lokaal te werken moet je eerst een model naar je Mac downloaden. Ga naar Instellingen → Modellen om lokale modellen te beheren."],
  ],
  "pt.json": [
    ["messageList.onThisComputer", "{modelName} neste computador", "{modelName} neste dispositivo", "{modelName} neste Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} neste computador", "{modelName} neste dispositivo", "{modelName} neste Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} neste computador", "{modelName} neste dispositivo", "{modelName} neste Mac"],
    ["otariConnect.foundLocal", "Suas conversas ficam neste computador.", "Suas conversas ficam neste dispositivo.", "Suas conversas ficam neste Mac."],
    ["otariConnect.insecure", "Use um endereço https://. http:// simples só funciona para este computador.", "Use um endereço https://. http:// simples só funciona para este dispositivo.", "Use um endereço https://. http:// simples só funciona para este Mac."],
    ["otariSettings.description", "Entre no otari.ai ou use o Otari neste computador.", "Entre no otari.ai ou use o Otari neste dispositivo.", "Entre no otari.ai ou use o Otari neste Mac."],
    ["switchModelModal.localModelsDescription", "Para utilizar a inferência local, primeiro tem de transferir um modelo para o seu computador. Vá a Definições → Modelos para gerir os modelos locais.", "Para utilizar a inferência local, primeiro tem de transferir um modelo para o seu dispositivo. Vá a Definições → Modelos para gerir os modelos locais.", "Para utilizar a inferência local, primeiro tem de transferir um modelo para o seu Mac. Vá a Definições → Modelos para gerir os modelos locais."],
  ],
  "ru.json": [
    ["messageList.onThisComputer", "{modelName} на этом компьютере", "{modelName} на этом устройстве", "{modelName} на этом Mac"],
    ["modelsBottomBar.onThisComputer", "{modelName} на этом компьютере", "{modelName} на этом устройстве", "{modelName} на этом Mac"],
    ["onboardingSuccess.onThisComputer", "{modelName} на этом компьютере", "{modelName} на этом устройстве", "{modelName} на этом Mac"],
    ["otariConnect.foundLocal", "Ваши чаты остаются на этом компьютере.", "Ваши чаты остаются на этом устройстве.", "Ваши чаты остаются на этом Mac."],
    ["otariConnect.insecure", "Используйте адрес https://. Обычный http:// работает только для этого компьютера.", "Используйте адрес https://. Обычный http:// работает только для этого устройства.", "Используйте адрес https://. Обычный http:// работает только для этого Mac."],
    ["otariSettings.description", "Войдите в otari.ai или используйте Otari на этом компьютере.", "Войдите в otari.ai или используйте Otari на этом устройстве.", "Войдите в otari.ai или используйте Otari на этом Mac."],
    ["switchModelModal.localModelsDescription", "Чтобы использовать локальный инференс, сначала скачайте модель на компьютер. Перейдите в Настройки → Модели для управления локальными моделями.", "Чтобы использовать локальный инференс, сначала скачайте модель на устройство. Перейдите в Настройки → Модели для управления локальными моделями.", "Чтобы использовать локальный инференс, сначала скачайте модель на Mac. Перейдите в Настройки → Модели для управления локальными моделями."],
  ],
  "tr.json": [
    ["messageList.onThisComputer", "Bu bilgisayardaki {modelName}", "Bu cihazdaki {modelName}", "Bu Mac'teki {modelName}"],
    ["modelsBottomBar.onThisComputer", "Bu bilgisayardaki {modelName}", "Bu cihazdaki {modelName}", "Bu Mac'teki {modelName}"],
    ["onboardingSuccess.onThisComputer", "Bu bilgisayardaki {modelName}", "Bu cihazdaki {modelName}", "Bu Mac'teki {modelName}"],
    ["otariConnect.foundLocal", "Sohbetleriniz bu bilgisayarda kalır.", "Sohbetleriniz bu cihazda kalır.", "Sohbetleriniz bu Mac'te kalır."],
    ["otariConnect.insecure", "https:// adresi kullanın. Düz http:// yalnızca bu bilgisayar için çalışır.", "https:// adresi kullanın. Düz http:// yalnızca bu cihaz için çalışır.", "https:// adresi kullanın. Düz http:// yalnızca bu Mac için çalışır."],
    ["otariSettings.description", "otari.ai'de oturum açın veya bu bilgisayardaki Otari'yi kullanın.", "otari.ai'de oturum açın veya bu cihazdaki Otari'yi kullanın.", "otari.ai'de oturum açın veya bu Mac'teki Otari'yi kullanın."],
    ["switchModelModal.localModelsDescription", "Yerel çıkarımı kullanmak için öncelikle bilgisayarınıza bir model indirmeniz gerekir. Yerel modelleri yönetmek için Ayarlar → Modeller'e gidin.", "Yerel çıkarımı kullanmak için öncelikle cihazınıza bir model indirmeniz gerekir. Yerel modelleri yönetmek için Ayarlar → Modeller'e gidin.", "Yerel çıkarımı kullanmak için öncelikle Mac'inize bir model indirmeniz gerekir. Yerel modelleri yönetmek için Ayarlar → Modeller'e gidin."],
  ],
  "vi.json": [
    ["messageList.onThisComputer", "{modelName} trên máy tính này", "{modelName} trên thiết bị này", "{modelName} trên Mac này"],
    ["modelsBottomBar.onThisComputer", "{modelName} trên máy tính này", "{modelName} trên thiết bị này", "{modelName} trên Mac này"],
    ["onboardingSuccess.onThisComputer", "{modelName} trên máy tính này", "{modelName} trên thiết bị này", "{modelName} trên Mac này"],
    ["otariConnect.foundLocal", "Các cuộc trò chuyện của bạn ở lại trên máy tính này.", "Các cuộc trò chuyện của bạn ở lại trên thiết bị này.", "Các cuộc trò chuyện của bạn ở lại trên Mac này."],
    ["otariConnect.insecure", "Hãy dùng địa chỉ https://. http:// thông thường chỉ dùng được cho máy tính này.", "Hãy dùng địa chỉ https://. http:// thông thường chỉ dùng được cho thiết bị này.", "Hãy dùng địa chỉ https://. http:// thông thường chỉ dùng được cho Mac này."],
    ["otariSettings.description", "Đăng nhập otari.ai hoặc dùng Otari trên máy tính này.", "Đăng nhập otari.ai hoặc dùng Otari trên thiết bị này.", "Đăng nhập otari.ai hoặc dùng Otari trên Mac này."],
    ["switchModelModal.localModelsDescription", "Để sử dụng suy luận cục bộ, bạn cần tải một mô hình về máy tính trước. Đi tới Cài đặt → Mô hình để quản lý các mô hình cục bộ.", "Để sử dụng suy luận cục bộ, bạn cần tải một mô hình về thiết bị trước. Đi tới Cài đặt → Mô hình để quản lý các mô hình cục bộ.", "Để sử dụng suy luận cục bộ, bạn cần tải một mô hình về Mac trước. Đi tới Cài đặt → Mô hình để quản lý các mô hình cục bộ."],
  ],
  "zh-CN.json": [
    ["messageList.onThisComputer", "此电脑上的 {modelName}", "这台设备上的 {modelName}", "这台 Mac 上的 {modelName}"],
    ["modelsBottomBar.onThisComputer", "此电脑上的 {modelName}", "这台设备上的 {modelName}", "这台 Mac 上的 {modelName}"],
    ["onboardingSuccess.onThisComputer", "此电脑上的 {modelName}", "这台设备上的 {modelName}", "这台 Mac 上的 {modelName}"],
    ["otariConnect.foundLocal", "你的聊天内容留在此电脑上。", "你的聊天内容留在这台设备上。", "你的聊天内容留在这台 Mac 上。"],
    ["otariConnect.insecure", "请使用 https:// 地址。普通 http:// 仅适用于这台电脑。", "请使用 https:// 地址。普通 http:// 仅适用于这台设备。", "请使用 https:// 地址。普通 http:// 仅适用于这台 Mac。"],
    ["otariSettings.description", "登录 otari.ai，或使用这台电脑上的 Otari。", "登录 otari.ai，或使用这台设备上的 Otari。", "登录 otari.ai，或使用这台 Mac 上的 Otari。"],
    ["switchModelModal.localModelsDescription", "要使用本地推理，你需要先下载一个模型到电脑上。前往 设置 → 模型 管理本地模型。", "要使用本地推理，你需要先下载一个模型到设备上。前往 设置 → 模型 管理本地模型。", "要使用本地推理，你需要先下载一个模型到 Mac 上。前往 设置 → 模型 管理本地模型。"],
  ],
  "zh-TW.json": [
    ["messageList.onThisComputer", "這台電腦上的 {modelName}", "這台裝置上的 {modelName}", "這台 Mac 上的 {modelName}"],
    ["modelsBottomBar.onThisComputer", "這台電腦上的 {modelName}", "這台裝置上的 {modelName}", "這台 Mac 上的 {modelName}"],
    ["onboardingSuccess.onThisComputer", "這台電腦上的 {modelName}", "這台裝置上的 {modelName}", "這台 Mac 上的 {modelName}"],
    ["otariConnect.foundLocal", "你的聊天內容會留在這台電腦上。", "你的聊天內容會留在這台裝置上。", "你的聊天內容會留在這台 Mac 上。"],
    ["otariConnect.insecure", "請使用 https:// 位址。一般 http:// 只適用於這台電腦。", "請使用 https:// 位址。一般 http:// 只適用於這台裝置。", "請使用 https:// 位址。一般 http:// 只適用於這台 Mac。"],
    ["otariSettings.description", "登入 otari.ai，或使用這台電腦上的 Otari。", "登入 otari.ai，或使用這台裝置上的 Otari。", "登入 otari.ai，或使用這台 Mac 上的 Otari。"],
    ["switchModelModal.localModelsDescription", "若要使用本機推論，您必須先將模型下載到電腦。請前往「設定」→「模型」以管理本機模型。", "若要使用本機推論，您必須先將模型下載到裝置。請前往「設定」→「模型」以管理本機模型。", "若要使用本機推論，您必須先將模型下載到 Mac。請前往「設定」→「模型」以管理本機模型。"],
  ],
};

// filename is the compiled catalog's basename, e.g. "es.json". isMac
// selects the Mac variant; otherwise the device variant, on every platform.
export function swapComputerWording(code, filename, isMac) {
  const rows = COMPUTER_WORDING[filename];
  if (!rows) return code;
  for (const [key, original, device, mac] of rows) {
    code = replace(code, `"${key}": "${original}"`, `"${key}": "${isMac ? mac : device}"`);
  }
  return code;
}

// goose's own src/i18n/index.ts: loadMessages("en") returns {} ("English
// strings live in source code as defaultMessage — no catalog needed"), so
// the compiled en.json catalog COMPUTER_WORDING edits above never render:
// English always shows these three components' own defaultMessage literal.
// Unlike DEVICE_WORDING's English row (already "this Mac" and only needing
// an off-mac swap via neutralFallbacks), this baseline says "computer" on
// every platform, so both variants need a real swap here, on every system.
export function onThisComputerSource(code, isMac) {
  return replace(code, "defaultMessage: '{modelName} on this computer'",
    `defaultMessage: '{modelName} on this ${isMac ? "Mac" : "device"}'`);
}

export function localModelsDescriptionSource(code, isMac) {
  return replace(code,
    "'To use local inference, you need to download a model to your computer first. Go to Settings → Models to manage local models.'",
    `'To use local inference, you need to download a model to your ${isMac ? "Mac" : "device"} first. Go to Settings → Models to manage local models.'`);
}
