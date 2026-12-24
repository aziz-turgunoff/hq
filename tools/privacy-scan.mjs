// Privacy check for a PUBLIC repository: no real card numbers and none of the owner's own figures or names.
//
//   node tools/privacy-scan.mjs                 scan every tracked text file (and the local list, if there is one)
//   node tools/privacy-scan.mjs --range A..B    also scan the commit messages and added lines of a push range
//   node tools/privacy-scan.mjs --self-test     prove the scanner catches a planted value, then exit
//
// Two layers:
//  1. Generic, in the repo: a run of 13-19 digits that passes the Luhn check (a real card number), unless it is a
//     published test number. Needs nothing local, so the tracked test (privacy-scan.test.mjs) always runs it.
//  2. A private list kept OUTSIDE the repo (default ~/.hq-privacy-list.txt, or the path in HQ_PRIVACY_LIST): one literal
//     per line, or "re:<regex>"; blank lines and "#" comments are ignored. Put in it only what must never appear
//     (the last four digits of a real card, a bank name that goes with them, a shop, an e-mail), never a balance.
//     The list is read here and NEVER printed: a hit reports file:line and the entry's position only.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_PATH = /(^|\/)(node_modules|dist|\.git)\/|package-lock\.json$|\.(png|jpe?g|gif|webp|ico|woff2?|pdf)$|(^|\/)supabase\/functions\/mcp\/_gen\//i;
const TEST_NUMBERS = new Set(['4242424242424242', '4000056655665556', '5555555555554444', '378282246310005', '6011111111111117', '4111111111111111']);

/** Luhn check of a digit string. */
export function luhn(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** An invented Luhn-valid number built from a prefix at run time, so no card-like literal ever sits in the source. */
export function invented(prefix = ['4539', '1488', '0343', '64'].join('')) {
  for (let d = 0; d < 10; d += 1) if (luhn(prefix + d)) return prefix + d;
  return prefix;
}

/** Real-looking card numbers in a text: 13-19 digits, spaces or dashes allowed between groups, Luhn-valid. */
export function cardNumbers(text) {
  const found = [];
  const re = /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-]|\.\d)/g; // not inside a uuid, an id or a decimal
  for (const m of text.matchAll(re)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (/^(\d)\1+$/.test(digits) || TEST_NUMBERS.has(digits)) continue;
    if (luhn(digits)) found.push({ index: m.index ?? 0 });
  }
  return found;
}

/** The private list: [{ test(line) }], or [] when there is no list. Never logs anything. */
export function loadList(path = process.env.HQ_PRIVACY_LIST || join(homedir(), '.hq-privacy-list.txt')) {
  if (!existsSync(path)) return { entries: [], path: null };
  const entries = [];
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('re:')) {
      try {
        const re = new RegExp(line.slice(3), 'i');
        entries.push((text) => re.test(text));
      } catch {
        // a broken pattern is skipped, never echoed
      }
    } else {
      const needle = line.toLowerCase();
      entries.push((text) => text.toLowerCase().includes(needle));
    }
  }
  return { entries, path };
}

/** Findings in one text: [{ line, why }]. `why` never contains the matched value or any list entry. */
export function scanText(text, list = []) {
  const out = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    if (cardNumbers(l).length) out.push({ line: i + 1, why: 'a card number (Luhn-valid digit run)' });
    list.forEach((hit, n) => {
      if (hit(l)) out.push({ line: i + 1, why: `private list entry #${n + 1}` });
    });
  });
  return out;
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

export function scanTracked(list) {
  const hits = [];
  for (const file of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
    if (SKIP_PATH.test(file)) continue;
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\0')) continue;
    for (const h of scanText(text, list)) hits.push({ where: `${file}:${h.line}`, why: h.why });
  }
  return hits;
}

/** Commit messages and ADDED lines of a push range (a..b). */
export function scanRange(range, list) {
  const hits = [];
  for (const h of scanText(git(['log', '--format=%B', range]), list)) hits.push({ where: `commit message (line ${h.line})`, why: h.why });
  let file = '';
  let ln = 0;
  for (const l of git(['diff', '--unified=0', '--no-color', range]).split('\n')) {
    if (l.startsWith('+++ ')) file = l.slice(6);
    else if (l.startsWith('@@')) ln = Number(/\+(\d+)/.exec(l)?.[1] ?? 0) - 1;
    else if (l.startsWith('+')) {
      ln += 1;
      if (SKIP_PATH.test(file)) continue;
      for (const h of scanText(l.slice(1), list)) hits.push({ where: `${file}:${ln} (pushed)`, why: h.why });
    }
  }
  return hits;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    const planted = invented().replace(/(\d{4})(?=\d)/g, '$1 ');
    const ok = scanText(`x ${planted} y`).length === 1 && scanText(['4242', '4242', '4242', '4242'].join(' ')).length === 0 && scanText('amount 1284.37 last4 4417').length === 0;
    console.log(ok ? 'privacy scan self-test: ok' : 'privacy scan self-test: FAILED');
    process.exit(ok ? 0 : 1);
  }
  const { entries, path } = loadList();
  const range = args[args.indexOf('--range') + 1];
  const hits = [...scanTracked(entries), ...(args.includes('--range') && range ? scanRange(range, entries) : [])];
  console.log(path ? `private list: ${entries.length} entries (content not shown)` : 'private list: none found (only the generic check ran)');
  if (hits.length) {
    for (const h of hits) console.error(`PRIVACY: ${h.where} - ${h.why}`);
    console.error(`${hits.length} finding(s). Nothing was pushed.`);
    process.exit(1);
  }
  console.log('privacy scan: clean');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\//g, '\\') || process.argv[1]?.endsWith('privacy-scan.mjs')) main();
