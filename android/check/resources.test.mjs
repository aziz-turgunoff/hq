// Checks the text resources and screens WITHOUT Android: same keys in English, Russian and Uzbek (Latin), same
// placeholders, no empty text, every R.string used in the Kotlin code exists, every Maker has its steps in all
// languages, accessibility and dark-mode basics are present. Run: node --test check/resources.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const strings = (p) => {
  const out = {};
  for (const m of read(p).matchAll(/<string name="([^"]+)">([\s\S]*?)<\/string>/g)) out[m[1]] = m[2];
  return out;
};
const L = { en: strings('app/src/main/res/values/strings.xml'), ru: strings('app/src/main/res/values-ru/strings.xml'), uz: strings('app/src/main/res/values-uz/strings.xml') };
const placeholders = (s) => [...s.matchAll(/%\d\$[sd]/g)].map((m) => m[0]).sort().join(',');
const kotlin = readdirSync(new URL('app/src/main/kotlin/app/hq360/', root)).filter((f) => f.endsWith('.kt')).map((f) => read('app/src/main/kotlin/app/hq360/' + f)).join('\n');

test('the three languages have exactly the same keys', () => {
  const k = Object.keys(L.en).sort();
  assert.deepEqual(Object.keys(L.ru).sort(), k);
  assert.deepEqual(Object.keys(L.uz).sort(), k);
});
test('no empty text, and the same placeholders in every language', () => {
  for (const [key, en] of Object.entries(L.en)) {
    for (const lang of ['ru', 'uz']) {
      assert.ok(L[lang][key].trim().length > 0, `${lang}.${key} is empty`);
      assert.equal(placeholders(L[lang][key]), placeholders(en), `${lang}.${key}: placeholders differ`);
    }
  }
});
test('Russian is Cyrillic and Uzbek is Latin script (no Cyrillic letters except in quoted Russian-free text)', () => {
  assert.ok(/[А-Яа-я]/.test(L.ru.consent_body));
  for (const [k, v] of Object.entries(L.uz)) assert.ok(!/[А-Яа-яЁё]/.test(v), `uz.${k} has Cyrillic letters`);
  for (const [k, v] of Object.entries(L.ru)) if (!['app_name', 'btn_ok', 'maker_label_plain'].includes(k)) assert.ok(/[А-Яа-яЁё]/.test(v), `ru.${k} has no Russian text`);
});
test('Uzbek uses the proper letters oʻ gʻ (U+02BB) and not ASCII apostrophes', () => {
  for (const [k, v] of Object.entries(L.uz)) assert.ok(!/[a-z]'[a-z]/i.test(v.replace(/\\'/g, "'")) || false, `uz.${k} has an ASCII apostrophe inside a word`);
});
test('every R.string used by the code exists; every string is used or is a steps_* string reached through Maker', () => {
  const manifestText = read('app/src/main/AndroidManifest.xml');
  const used = new Set([...kotlin.matchAll(/R\.string\.([a-z_0-9]+)/g), ...manifestText.matchAll(/@string\/([a-z_0-9]+)/g)].map((m) => m[1]));
  used.add('asset_statements'); // made by Gradle (resValue), not in strings.xml
  for (const u of used) assert.ok(u in L.en || u === 'asset_statements', `R.string.${u} is missing`);
  for (const k of Object.keys(L.en)) assert.ok(used.has(k), `string ${k} is never used`);
});
test('every Maker has its steps text in all languages, and ReaderActivity maps every Maker', () => {
  const makers = read('app/src/main/kotlin/app/hq360/Makers.kt');
  const keys = [...makers.matchAll(/^\s+[A-Z]+\("([a-z]+)",/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 6);
  for (const key of keys) for (const lang of Object.keys(L)) assert.ok(L[lang][`steps_${key}`]?.length > 40, `${lang} steps_${key}`);
  const names = [...makers.matchAll(/^\s+([A-Z]+)\("[a-z]+",/gm)].map((m) => m[1]);
  for (const n of names) assert.ok(new RegExp(`Maker\\.${n} -> R\\.string\\.steps_`).test(kotlin), `ReaderActivity does not map Maker.${n}`);
});
test('consent page: says what is read, dropped, stored, and has Agree and a decline; Agree comes before notification access', () => {
  for (const lang of Object.keys(L)) {
    assert.ok(L[lang].consent_body.length > 800, `${lang} consent_body is too short to be a real disclosure`);
    assert.ok(L[lang].consent_agree && L[lang].consent_decline);
  }
  assert.match(L.en.consent_body, /WHAT IT READS[\s\S]*WHAT IT DROPS[\s\S]*WHAT IT STORES[\s\S]*YOUR CONTROL/);
  assert.match(L.ru.consent_body, /ЧТО ЧИТАЕТСЯ[\s\S]*ЧТО ОТБРАСЫВАЕТСЯ[\s\S]*ЧТО ХРАНИТСЯ[\s\S]*ВАШ КОНТРОЛЬ/);
  assert.match(L.uz.consent_body, /NIMA OʻQILADI[\s\S]*NIMA TASHLAB YUBORILADI[\s\S]*NIMA SAQLANADI[\s\S]*SIZNING NAZORATINGIZ/);
  assert.match(kotlin, /if \(store\.consented\(\)\) showHome\(\) else showConsent\(\)/, 'first screen must be the consent page when not agreed');
  assert.match(kotlin, /if \(!store\.consented\(\)\) return/, 'the service must read nothing without agreement');
  const home = kotlin.slice(kotlin.indexOf('private fun showHome'));
  assert.ok(home.indexOf('ACTION_NOTIFICATION_LISTENER_SETTINGS') > 0, 'access button exists only on the home screen, after agreement');
  assert.ok(!kotlin.slice(0, kotlin.indexOf('private fun showHome')).includes('ACTION_NOTIFICATION_LISTENER_SETTINGS'), 'consent page must not open notification access');
});
test('"Delete everything" exists, confirms, clears the whole store and returns to the consent page', () => {
  assert.match(kotlin, /fun deleteAll\(\) = prefs\.edit\(\)\.clear\(\)\.commit\(\)/);
  assert.match(kotlin, /store\.deleteAll\(\)[\s\S]*showConsent\(\)/);
  assert.ok(L.en.btn_delete_all && L.en.delete_message.includes('cannot be undone'));
});
test('banks are all off by default: the store default is the empty set', () => {
  assert.match(kotlin, /getStringSet\("enabled_banks", emptySet\(\)\)/);
});
test('settings screens are never opened blindly: every startActivity of a system screen goes through open()', () => {
  const main = read('app/src/main/kotlin/app/hq360/ReaderActivity.kt');
  const body = main.replace(/private fun open[\s\S]*?\n    }\n/, '');
  const direct = [...body.matchAll(/startActivity\(([^)]*)/g)].map((m) => m[1]);
  assert.deepEqual(direct.filter((d) => /Settings\./.test(d)), [], 'a Settings screen is started without the check');
  // resolveActivity() can answer "none" on Android 11+ although the screen exists (package visibility): do not decide by it
  assert.ok(!/resolveActivity|queryIntentActivities/.test(main), 'do not decide by resolveActivity');
  const open = main.match(/private fun open\(intent: Intent[\s\S]*?\n    }\n/)[0];
  assert.match(open, /startActivity\(intent\)/);
  assert.match(open, /catch \(_: ActivityNotFoundException\)/);
  assert.match(open, /catch \(_: SecurityException\)/);
  assert.match(open, /R\.string\.not_available/, 'the manual path is shown when the screen cannot be opened');
});
test('a native way in exists that needs no website: one launcher, first start opens the reader, long-press shortcut, Open HQ button', () => {
  const m = read('app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
  assert.equal([...m.matchAll(/android\.intent\.category\.LAUNCHER/g)].length, 1, 'exactly one launcher icon');
  assert.match(m, /<activity\s+android:name="\.StartActivity"[\s\S]*?android\.intent\.category\.LAUNCHER/);
  assert.match(m, /LauncherActivity"\s+android:exported="false"/, 'the web part is internal, started by StartActivity');
  const start = read('app/src/main/kotlin/app/hq360/StartActivity.kt');
  assert.match(start, /if \(first\) reader else Intent\(\)\.setClassName\(this, TWA_LAUNCHER\)/, 'first start = reader, later = website');
  assert.match(start, /setFirstStartDone/);
  assert.match(start, /Intent\(this, ReaderActivity::class\.java\)\.setAction\(Intent\.ACTION_VIEW\)/, 'the shortcut targets the reader by class, so it fits any applicationId');
  assert.match(start, /dynamicShortcuts = listOf\(info\)/);
  assert.ok(!/com\.example|testonly/.test(start), 'no application id written in the code');
  assert.match(read('app/src/main/kotlin/app/hq360/ReaderActivity.kt'), /openHq\(\)/);
  for (const lang of Object.keys(L)) for (const k of ['shortcut_short', 'shortcut_long', 'btn_open_hq', 'open_hq_failed']) assert.ok(L[lang][k]?.length > 2, `${lang} ${k}`);
  // the reader works with no website: it has no dependency on the web page
  assert.ok(!/hqStartUrl|WebView/.test(read('app/src/main/kotlin/app/hq360/ReaderActivity.kt')));
});
test('accessibility and display: sp text, headings, 48dp buttons, scrolling, no hard-coded colours, day and night themes', () => {
  const main = read('app/src/main/kotlin/app/hq360/ReaderActivity.kt');
  assert.match(main, /COMPLEX_UNIT_SP/);
  assert.match(main, /isAccessibilityHeading/);
  assert.match(main, /minHeight = dp\(48\)/);
  assert.match(main, /ScrollView/);
  assert.ok(!/setTextColor|setBackgroundColor|Color\./.test(main), 'colours must come from the system theme');
  assert.match(read('app/src/main/res/values/themes.xml'), /Theme\.DeviceDefault\.Light/);
  assert.match(read('app/src/main/res/values-night/themes.xml'), /parent="android:Theme\.DeviceDefault"/);
  assert.match(read('app/src/main/AndroidManifest.xml'), /android:theme="@style\/AppTheme"/);
});
test('the applicationId is written in exactly one place and is marked "decide before the store"', () => {
  const props = read('gradle.properties');
  assert.match(props, /DECIDE BEFORE THE STORE/);
  assert.match(props, /^hq360ApplicationId=/m);
  const gradle = read('app/build.gradle.kts');
  assert.equal([...gradle.matchAll(/applicationId\s*=/g)].length, 1);
  assert.match(gradle, /gradleProperty\("hq360ApplicationId"\)/);
});
test('neutral product: no bank name in the app name, package, applicationId or build names', () => {
  const files = ['app/build.gradle.kts', 'settings.gradle.kts', 'gradle.properties', 'app/src/main/AndroidManifest.xml', 'app/src/main/res/values/strings.xml'];
  for (const f of files) assert.ok(!/uzum|kapital/i.test(read(f).replace(/<package android:name="[^"]+" \/>/g, '').replace(/<!--[\s\S]*?-->/g, '')), `${f} mentions a bank`);
  assert.ok(!/uzum|kapital|\bpayme\b|\bclick\b|\bdavr|\bagro/i.test(kotlin), 'Kotlin code mentions a bank');
});

test('HQ360 shell: no permission at all, the web start page and the native screen are wired, nothing can be sent', () => {
  const m = read('app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/<uses-permission/.test(m), 'the first build declares no permission (no INTERNET, SMS, accessibility, QUERY_ALL_PACKAGES)');
  assert.ok(!/QUERY_ALL_PACKAGES/.test(m));
  assert.match(m, /com\.google\.androidbrowserhelper\.trusted\.LauncherActivity/);
  assert.match(m, /android\.support\.customtabs\.trusted\.DEFAULT_URL" android:value="\$\{hqStartUrl\}"/);
  assert.match(m, /<data android:scheme="hq360" android:host="reader" \/>/);
  assert.match(m, /android\.intent\.category\.BROWSABLE/);
  const gradle = read('app/build.gradle.kts');
  assert.match(gradle, /com\.google\.androidbrowserhelper:androidbrowserhelper:2\.8\.0/);
  assert.match(gradle, /"\$webOrigin\$startPath\?app=android&pkg=\$appId"/);
  const props = read('gradle.properties');
  assert.match(props, /android\.useAndroidX=true/);
  assert.match(props, /hq360WebOrigin=https:\/\/aziz-turgunoff\.github\.io\n/);
  assert.match(props, /hq360StartPath=\/hq\//);
  assert.match(props, /DECIDE BEFORE THE STORE/);
  // nothing in the Kotlin code can open a connection
  for (const bad of ['java.net', 'HttpURLConnection', 'okhttp', 'WebView', 'Socket', 'URL(']) assert.ok(!kotlin.includes(bad), `Kotlin code uses ${bad}`);
});
test('the workflow runs only for feat/android and android/, has a read-only token, pinned hashes and the permission gate', () => {
  const wf = readFileSync(new URL('../../.github/workflows/android.yml', import.meta.url), 'utf8');
  assert.match(wf, /branches: \[feat\/android\]/);
  assert.match(wf, /- 'android\/\*\*'/);
  assert.match(wf, /permissions:\r?\n  contents: read/);
  assert.match(wf, /if: github\.ref == 'refs\/heads\/feat\/android'/);
  for (const m of wf.matchAll(/uses: (\S+)@(\S+)/g)) assert.match(m[2], /^[0-9a-f]{40}$/, `${m[1]} is not pinned to a full hash`);
  assert.match(wf, /aapt2/);
  assert.match(wf, /DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION/);
  assert.ok(!/secrets\./.test(wf), 'no secrets in this workflow');
});
