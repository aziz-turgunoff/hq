// Runs the SAME data files as the Kotlin unit tests (assets/rules/common.json, assets/banks/*.json, test banks and
// test cases) through a short JavaScript port of the filter, Catalog and Maker logic.
// It checks the DATA and the invented fixtures here, where there is no Java. It does NOT test the Kotlin code: that is only
// compiled and tested on the build machine. Run: node --test check/filter-rules.test.mjs  (give the file itself;
// `node --test check/` fails on Node 24).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const json = (p) => JSON.parse(read(p));
const jsonDir = (p) => readdirSync(new URL(p, root)).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: f, data: json(p + f) }));

const compile = (list = []) => list.map((r) => ({ id: r.id, re: new RegExp(r.pattern, r.flags) }));
function makeCatalog(commonJson, bankJsons) {
  const c = {
    amount: new RegExp(commonJson.amount.pattern, commonJson.amount.flags),
    sensitive: compile(commonJson.sensitive),
    sensitiveSoft: compile(commonJson.sensitiveSoft),
    advert: compile(commonJson.advert),
  };
  const banks = bankJsons.map((b) => ({
    id: b.id, displayName: b.displayName, kind: b.kind ?? 'bank', packages: new Set(b.packages), formatStatus: b.formatStatus ?? 'unknown',
    extraSensitive: compile(b.extraSensitive), extraAdvert: compile(b.extraAdvert),
  }));
  const ids = banks.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate bank id');
  const pk = banks.flatMap((b) => [...b.packages]);
  assert.equal(new Set(pk).size, pk.length, 'a package id belongs to two banks');
  const rid = [...c.sensitive, ...c.sensitiveSoft, ...c.advert, ...banks.flatMap((b) => [...b.extraSensitive, ...b.extraAdvert])].map((r) => r.id);
  assert.equal(new Set(rid).size, rid.length, 'duplicate rule id');
  return { common: c, banks };
}
const enabledBankFor = (cat, pkg, enabled) => cat.banks.find((b) => enabled.includes(b.id) && b.packages.has(pkg));

function judge(cat, pkg, enabled, text) {
  const bank = enabledBankFor(cat, pkg, enabled);
  if (!bank) return { verdict: 'NOT_ALLOWED', rule: null };
  const body = text().trim();
  if (body === '') return { verdict: 'EMPTY', rule: 'empty' };
  const s = [...cat.common.sensitive, ...bank.extraSensitive].find((r) => r.re.test(body));
  if (s) return { verdict: 'SENSITIVE', rule: s.id };
  if (!cat.common.amount.test(body)) {
    const soft = cat.common.sensitiveSoft.find((r) => r.re.test(body));
    if (soft) return { verdict: 'SENSITIVE', rule: soft.id };
    const a = [...cat.common.advert, ...bank.extraAdvert].find((r) => r.re.test(body));
    if (a) return { verdict: 'ADVERT', rule: a.id };
  }
  return { verdict: 'CATCH', rule: null };
}
// The final gate before anything could ever be SENT: any hard code rule matching the raw text blocks it, whatever a parser says.
const neverSend = (cat, bankId, text) => [...cat.common.sensitive, ...(cat.banks.find((b) => b.id === bankId)?.extraSensitive ?? [])].some((r) => r.re.test(text.trim()));
const installedBanks = (cat, isInstalled) => cat.banks.filter((b) => [...b.packages].some(isInstalled));
const mask = (s) => s.replace(/\p{Nd}/gu, '#'); // every decimal digit of any script, like Char.isDigit() in Kotlin

// ---- data ----
const commonJson = json('app/src/main/assets/rules/common.json');
const realBanks = jsonDir('app/src/main/assets/banks/');
const testBank = json('app/src/test/resources/banks-test/demo.json');
const real = makeCatalog(commonJson, realBanks.map((b) => b.data));
const withDemo = makeCatalog(commonJson, [...realBanks.map((b) => b.data), testBank]);

const caseFiles = jsonDir('app/src/test/resources/cases/');
for (const { file, data } of caseFiles) {
  for (const c of data.judge ?? []) {
    test(`judge [${file}]: ${c.name}`, () => {
      const enabled = c.enabled ?? data.enabled ?? [data.bank];
      let reads = 0;
      const out = judge(withDemo, c.pkg, enabled, () => { reads += 1; return c.text; });
      assert.equal(out.verdict, c.verdict);
      if (c.rule) assert.equal(out.rule, c.rule);
      if (c.verdict === 'CATCH' || c.verdict === 'NOT_ALLOWED') assert.equal(out.rule, null);
      if (c.verdict === 'NOT_ALLOWED') assert.equal(reads, 0, 'a notification of a bank that is off or unknown must never be read');
    });
  }
}
for (const c of caseFiles.find((f) => f.file === 'common.json').data.mask) test(`mask: ${JSON.stringify(c.in)}`, () => assert.equal(mask(c.in), c.out));

// ---- banks as data ----
test('every bank file is complete, confirmed, starts as "format unknown", and has no format yet', () => {
  for (const { file, data: b } of realBanks) {
    assert.equal(file, `${b.id}.json`);
    assert.ok(b.displayName && b.packages.length > 0 && ['bank', 'wallet'].includes(b.kind), file);
    assert.ok(b.packages.every((p) => /^[a-z][a-z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(p)), `${file}: package id shape`);
    assert.ok(/play\.google\.com\/store\/apps\/details\?id=/.test(b.packageSource) && b.packageConfirmedOn, `${file}: package id must come with its Google Play source`);
    assert.equal(b.formatStatus, 'unknown', `${file}: no format has been seen yet`);
    assert.deepEqual(b.formats, []);
  }
});
test('Uzum Bank is the first bank and its package is the confirmed one', () => {
  assert.equal(realBanks[0].file === 'agro.json' ? realBanks.find((b) => b.data.id === 'uzum').data.packages[0] : '', 'uz.kapitalbank.android');
  assert.ok(!real.banks.some((b) => b.packages.has('uz.uzum.app')), 'the shop app is not a bank');
});
test('no bank is ON by default: the catalog has no "enabled" flag and an empty enabled set reads nothing', () => {
  assert.ok(realBanks.every((b) => !('enabled' in b.data) && !('default' in b.data)));
  for (const b of real.banks) for (const p of b.packages) assert.equal(judge(real, p, [], () => 'x').verdict, 'NOT_ALLOWED');
});
test('a phone without any supported bank: nothing is installed -> empty list', () => {
  assert.deepEqual(installedBanks(real, () => false), []);
});
test('installed banks are found by any of their packages; only those', () => {
  assert.deepEqual(installedBanks(real, (p) => p === 'uz.kapitalbank.android').map((b) => b.id), ['uzum']);
  assert.deepEqual(installedBanks(withDemo, (p) => p === 'com.example.demobank.lite').map((b) => b.id), ['demo']);
});
test('the send gate: every case kept (CATCH) may be sent, every hard-code drop must never be sent', () => {
  for (const f of caseFiles) for (const c of f.data.judge ?? []) {
    const enabled = c.enabled ?? f.data.enabled ?? [f.data.bank];
    const bank = withDemo.banks.find((b) => b.packages.has(c.pkg));
    if (!bank || !enabled.includes(bank.id)) continue;
    const hard = c.verdict === 'SENSITIVE' && !withDemo.common.sensitiveSoft.some((r) => r.id === c.rule);
    assert.equal(neverSend(withDemo, bank.id, c.text), hard, `${f.file}: ${c.name}`);
  }
});
test('catalog validation: duplicates are refused', () => {
  const b = realBanks[0].data;
  assert.throws(() => makeCatalog(commonJson, [b, b]), /duplicate bank id/);
  assert.throws(() => makeCatalog(commonJson, [b, { ...b, id: 'other' }]), /package id belongs to two/);
  assert.throws(() => makeCatalog(commonJson, [{ ...b, extraSensitive: [{ id: 'strong-phrase', pattern: 'x' }] }]), /duplicate rule id/);
});
test('the manifest has one <queries> package entry per bank package, and no QUERY_ALL_PACKAGES', () => {
  const m = read('app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
  const q = [...m.matchAll(/<package android:name="([^"]+)"\s*\/>/g)].map((x) => x[1]).sort();
  assert.deepEqual(q, realBanks.flatMap((b) => b.data.packages).sort());
  assert.ok(!/QUERY_ALL_PACKAGES/.test(m));
  assert.ok(!/<uses-permission/.test(m), 'stage one: no permission at all');
});
test('the three languages are covered by CATCH, SENSITIVE and ADVERT cases for Uzum', () => {
  const uz = caseFiles.find((f) => f.file === 'uzum.json').data.judge;
  const tag = (c) => (c.name.startsWith('ru') ? 'ru' : c.name.startsWith('uz-latin') ? 'uz-latin' : c.name.startsWith('uz-cyrillic') ? 'uz-cyrillic' : null);
  for (const lang of ['ru', 'uz-latin', 'uz-cyrillic']) for (const v of ['CATCH', 'SENSITIVE', 'ADVERT']) assert.ok(uz.some((c) => tag(c) === lang && c.verdict === v), `${lang} ${v}`);
});
test('every case that names a rule names an existing rule id', () => {
  const ids = [...withDemo.common.sensitive, ...withDemo.common.sensitiveSoft, ...withDemo.common.advert, ...withDemo.banks.flatMap((b) => [...b.extraSensitive, ...b.extraAdvert])].map((r) => r.id);
  for (const f of caseFiles) for (const c of f.data.judge ?? []) if (c.rule && c.rule !== 'empty') assert.ok(ids.includes(c.rule), c.rule);
});
test('fixtures hold only invented DEMO texts (no address or link)', () => assert.ok(!/@|https?:/.test(JSON.stringify(caseFiles))));
test('share text: no digit left, words (shop and person names) stay', () => {
  const out = [['Payment 12', 'Shop DEMO SHOP 50 000.00 UZS *1234'], ['T', 'Transfer to DEMO PERSON 7']].map(([a, b]) => mask(a) + '\n' + mask(b)).join('\n---\n');
  assert.ok(!/\p{Nd}/u.test(out));
  assert.ok(out.includes('DEMO SHOP') && out.includes('DEMO PERSON'));
});

// ---- makers (port of Makers.kt: the enum keys are read from the Kotlin file itself) ----
const makersKt = read('app/src/main/kotlin/app/hq360/Makers.kt');
const groupsOf = () => {
  const out = {};
  for (const m of makersKt.matchAll(/(SAMSUNG|XIAOMI|HUAWEI|OPPO|TECNO) to setOf\(([^)]*)\)/g)) out[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  return out;
};
const detect = (manufacturer, brand) => {
  const names = [manufacturer, brand].filter((x) => x != null).map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const [k, set] of Object.entries(groupsOf())) if (names.some((n) => set.some((s) => n === s || n.startsWith(s + ' ')))) return k;
  return 'PLAIN';
};
test('maker detection', () => {
  const t = [['samsung', 'samsung', 'SAMSUNG'], ['Samsung', null, 'SAMSUNG'], ['Xiaomi', 'Redmi', 'XIAOMI'], ['Xiaomi', 'POCO', 'XIAOMI'], ['xiaomi', 'xiaomi', 'XIAOMI'],
    ['HUAWEI', 'HONOR', 'HUAWEI'], ['HONOR', 'HONOR', 'HUAWEI'], ['OPPO', 'realme', 'OPPO'], ['realme', 'realme', 'OPPO'], ['vivo', 'vivo', 'OPPO'],
    ['TECNO', 'TECNO', 'TECNO'], ['INFINIX', 'Infinix', 'TECNO'], ['itel', 'itel', 'TECNO'], ['Google', 'google', 'PLAIN'], ['motorola', 'motorola', 'PLAIN'],
    ['', '', 'PLAIN'], [null, null, 'PLAIN'], ['  SAMSUNG ', null, 'SAMSUNG'], ['unknown', 'generic', 'PLAIN']];
  for (const [m, b, want] of t) assert.equal(detect(m, b), want, `${m}/${b}`);
});
test('Maker enum keys: one unique key per maker, PLAIN last (fallback), every group is a Maker', () => {
  const keys = [...makersKt.matchAll(/^\s+([A-Z]+)\("([a-z]+)",/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(keys.map((k) => k[0]), ['SAMSUNG', 'XIAOMI', 'HUAWEI', 'OPPO', 'TECNO', 'PLAIN']);
  assert.equal(new Set(keys.map((k) => k[1])).size, keys.length);
  assert.deepEqual(Object.keys(groupsOf()), keys.slice(0, -1).map((k) => k[0]));
});
