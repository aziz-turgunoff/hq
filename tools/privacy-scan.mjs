// Privacy check for a PUBLIC repository: no real card numbers and none of the owner's own figures or names.
//
//   node tools/privacy-scan.mjs                 scan every tracked text file (and the local list, if there is one)
//   node tools/privacy-scan.mjs --range "<rev args>"   scan every commit of a push: all messages and the lines each one ADDS
//                                               (a value added in one commit and removed in a later one is still caught).
//                                               e.g. --range "A..B"  or, for a new branch, --range "B --not --remotes=origin"
//   --require-list                              refuse when there is no private list, it is empty, or a "re:" line is broken
//                                               (the pre-push hook always passes it; the tracked test does not need the list)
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
  if (!existsSync(path)) return { entries: [], path: null, broken: [], wanted: path };
  const entries = [];
  const broken = []; // line numbers only, never the content
  let lineNo = 0;
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    lineNo += 1;
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('re:')) {
      try {
        const re = new RegExp(line.slice(3), 'i');
        entries.push((text) => re.test(text));
      } catch {
        broken.push(lineNo); // skipped, and reported by number only
      }
    } else {
      const needle = line.toLowerCase();
      entries.push((text) => text.toLowerCase().includes(needle));
    }
  }
  return { entries, path, broken, wanted: path };
}

/** Reasons the list cannot be trusted (empty = fine). Never contains list content. */
export function listProblems(list) {
  const out = [];
  if (!list.path) out.push(`no private list at ${list.wanted} (create it, one entry per line; see the header of tools/privacy-scan.mjs)`);
  else {
    if (list.entries.length === 0) out.push('the private list has no entries');
    if (list.broken.length) out.push(`the private list has ${list.broken.length} invalid "re:" line(s), line number(s): ${list.broken.join(', ')}`);
  }
  return out;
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

const git = (args, cwd) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, cwd });

export function scanTracked(list, cwd) {
  const hits = [];
  for (const file of git(['ls-files', '-z'], cwd).split('\0').filter(Boolean)) {
    if (SKIP_PATH.test(file)) continue;
    let text;
    try {
      text = readFileSync(cwd ? join(cwd, file) : file, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\0')) continue;
    for (const h of scanText(text, list)) hits.push({ where: `${file}:${h.line}`, why: h.why });
  }
  return hits;
}

/**
 * Every commit of a push: all messages, and the lines each commit ADDS (not the net diff of the two ends, so a
 * value added in one commit and removed in a later one is still found). `revArgs` is what `git log` takes:
 * "A..B", or for a new branch "B --not --remotes=origin". Throws when git cannot resolve it (the caller refuses).
 */
export function scanRange(revArgs, list, cwd) {
  const revs = Array.isArray(revArgs) ? revArgs : String(revArgs).split(/\s+/).filter(Boolean);
  const hits = [];
  const MARK = '\u0001COMMIT ';
  const out = git(['log', '--diff-merges=first-parent', '-p', '-U0', '--no-color', '--no-ext-diff', `--format=${MARK}%h%n%B`, ...revs], cwd);
  let commit = '';
  let inMessage = false;
  let message = [];
  let file = '';
  let ln = 0;
  let header = false; // between "diff --git" and the first hunk: only there is "+++ " a file name, not added text
  const flush = () => {
    for (const h of scanText(message.join('\n'), list)) hits.push({ where: `commit ${commit} message (line ${h.line})`, why: h.why });
    message = [];
  };
  for (const l of out.split('\n')) {
    if (l.startsWith(MARK)) {
      if (commit) flush();
      commit = l.slice(MARK.length).trim();
      inMessage = true;
      file = '';
      continue;
    }
    if (inMessage) {
      if (l.startsWith('diff --git ')) inMessage = false;
      else {
        message.push(l);
        continue;
      }
    }
    if (l.startsWith('diff --git ')) {
      header = true;
      file = '';
    } else if (header && l.startsWith('+++ ')) file = l.slice(4).replace(/^b\//, '');
    else if (l.startsWith('@@')) {
      header = false;
      ln = Number(/\+(\d+)/.exec(l)?.[1] ?? 0) - 1;
    }
    else if (!header && l.startsWith('+')) {
      ln += 1;
      if (SKIP_PATH.test(file)) continue;
      for (const h of scanText(l.slice(1), list)) hits.push({ where: `commit ${commit} ${file}:${ln} (added)`, why: h.why });
    }
  }
  if (commit) flush();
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
  const list = loadList();
  const { entries, path } = list;
  const rangeAt = args.indexOf('--range');
  const range = rangeAt >= 0 ? args[rangeAt + 1] : undefined;
  if (args.includes('--require-list')) {
    const problems = listProblems(list);
    if (problems.length) {
      for (const p of problems) console.error(`PRIVACY: ${p}`);
      console.error('Nothing was pushed: the check cannot be trusted without its list.');
      process.exit(1);
    }
  }
  let hits;
  try {
    hits = range ? scanRange(range, entries) : scanTracked(entries);
  } catch {
    console.error('PRIVACY: git could not list the commits of this push; refusing (fail closed).');
    process.exit(1);
  }
  console.log(path ? `private list: ${entries.length} entries (content not shown)` : 'private list: none found (only the generic check ran)');
  if (hits.length) {
    for (const h of hits) console.error(`PRIVACY: ${h.where} - ${h.why}`);
    console.error(`${hits.length} finding(s). Nothing was pushed.`);
    process.exit(1);
  }
  console.log('privacy scan: clean');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\//g, '\\') || process.argv[1]?.endsWith('privacy-scan.mjs')) main();
