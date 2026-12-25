#!/usr/bin/env node
// Living Slop Guard for Nota — zero dependencies, <1s execution.
// Usage: node scripts/slop-guard.mjs [--full] [--base <ref>] [--bugfix]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FEATURE_MAP = 'docs/FEATURE-MAP.md';
const BUGFIX_NET_LINE_LIMIT = 150;
const RULE_WORD_LIMITS = new Map([['AGENTS.md', 500], ['CLAUDE.md', 50]]);

const SKIP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.pdf', '.zip']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const DIFF_EXCLUDE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|^Sessions\/|^docs\/|\.(png|jpg|jpeg|webp|gif|svg|ico|woff2?)$/i;
const FRONTEND_RE = /^(App\.tsx|index\.tsx|supabaseClient\.ts|(components|hooks|services|utils|themes)\/)/;
const TEST_FILE_RE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)__tests__\//i;

const SECRET_PATTERNS = [
  ['API secret key', /\bsk-(?:live|test|proj|ant|or)-[A-Za-z0-9_-]{16,}\b/],
  ['GitHub token', /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['Slack token', /\bxox[bp]-[A-Za-z0-9-]{10,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Groq API key', /\bgsk_[A-Za-z0-9]{20,}\b/],
  ['Supabase token', /\b(?:sbp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{16,})\b/],
  ['Nota plaintext API key', /\bnota_[a-f0-9]{64}\b/],
  ['Private key block', new RegExp('-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIV' + 'ATE KEY-----')],
  ['JWT token', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/],
  ['server secret literal', /\b(?:SUPABASE_JWT_SECRET|SUPABASE_SERVICE_ROLE_KEY|GROQ_API_KEY)\s*[:=]\s*['"]?(?!your[-_]|replace[-_]|example|changeme|placeholder|process\.env|import\.meta|config\.)[A-Za-z0-9+/=._-]{16,}['"]?/],
  ['Postgres credential URL', /\bpostgres(?:ql)?:\/\/[^:\s/]+:[^@\s/]{8,}@(?!(?:localhost|127\.0\.0\.1)\b)[^\s'"`]+/i],
];

const CRITICAL_OP_RE = /\b(?:supabase\.from\(|supabase\.auth\.(?:signIn|signUp|updateUser|refreshSession|mfa\.(?:challenge|verify))|securityFetch\(|saveRemoteThemeConfig\(|onUpdateNote(?:Ref\.current)?\(|restRequest\([\s\S]{0,160}['"`](?:notes|folders|rpc\/))/;
const SILENT_CATCH_RE = /\.catch\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)?\s*=>\s*(?:\{\s*\}|undefined|null)\s*\)/;
const EMPTY_OR_COMMENT_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*\}/g;
const MOCK_CALL_RE = /\b(?:vi\.mock|jest\.mock|sinon\.stub|mockImplementation|mockReturnValue|mockResolvedValue|mockRejectedValue)\b/g;

function git(args) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function lineAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function filterScanFiles(list) {
  return [...new Set(list)].filter(f => {
    const full = path.join(ROOT, f);
    return fs.existsSync(full) && fs.lstatSync(full).isFile()
      && !SKIP_EXTS.has(path.extname(f).toLowerCase()) && path.basename(f) !== 'package-lock.json';
  });
}

function getRepoFiles() {
  const out = git(['ls-files', '--cached', '--others', '--exclude-standard']) || '';
  return filterScanFiles(out.split('\n').filter(Boolean));
}

function resolveBaseRef(explicitBase) {
  if (explicitBase) {
    if (!git(['rev-parse', '--verify', '--quiet', explicitBase])) {
      console.error(`slop-guard: ERROR invalid --base ref "${explicitBase}"`);
      process.exit(1);
    }
    return explicitBase;
  }
  const refs = [process.env.GITHUB_BASE_REF && `origin/${process.env.GITHUB_BASE_REF}`, 'origin/main', 'main', 'HEAD~1'].filter(Boolean);
  return refs.find(ref => git(['rev-parse', '--verify', '--quiet', ref])) || null;
}

function getDiffFiles(mergeBase) {
  const changed = (git(['diff', '--name-only', '--no-renames', '--diff-filter=ACMR', mergeBase || 'HEAD']) || '').split('\n').filter(Boolean);
  const untracked = (git(['ls-files', '--others', '--exclude-standard']) || '').split('\n').filter(Boolean);
  return filterScanFiles([...changed, ...untracked]);
}

function checkFeatureMap(findings) {
  const mapFull = path.join(ROOT, FEATURE_MAP);
  if (!fs.existsSync(mapFull)) {
    findings.push({ file: FEATURE_MAP, line: 1, rule: 'broken-feature-map-link', msg: 'Missing docs/FEATURE-MAP.md.' });
    return;
  }
  const mapDir = path.dirname(mapFull);
  const linkRe = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let inFence = false;
  fs.readFileSync(mapFull, 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return; }
    if (inFence) return;
    for (const m of line.matchAll(linkRe)) {
      const target = m[1];
      if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      const resolved = path.resolve(mapDir, clean);
      if ((resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) || !fs.existsSync(resolved)) {
        findings.push({ file: FEATURE_MAP, line: i + 1, rule: 'broken-feature-map-link', msg: `Broken link target "${target}".` });
      }
    }
  });
}

function checkFile(relPath, findings) {
  const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const lines = content.split('\n');
  const ext = path.extname(relPath).toLowerCase();
  const hit = (line, rule, msg) => findings.push({ file: relPath, line, rule, msg });

  const limit = RULE_WORD_LIMITS.get(relPath);
  if (limit) {
    const words = content.match(/\S+/g)?.length ?? 0;
    if (words > limit) hit(1, 'rule-file-bloat', `${words} words (limit: ${limit}). Move details to docs/.`);
  }

  // 1. Hardcoded secrets (all tracked/unignored text files except .env.example)
  if (path.basename(relPath) !== '.env.example') {
    for (let i = 0; i < lines.length; i++) {
      for (const [name, re] of SECRET_PATTERNS) {
        if (re.test(lines[i])) hit(i + 1, 'hardcoded-secret', `Possible hardcoded ${name}.`);
      }
    }
  }

  // 2. Stack scar: Supabase SQL must enable RLS on new tables, never disable RLS, and never grant to anon
  if (relPath.startsWith('supabase/') && ext === '.sql') {
    const cleanSql = content.replace(/--[^\n]*/g, s => ' '.repeat(s.length));
    for (const m of cleanSql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\b(?!\s*\.)/gi)) {
      const rlsRe = new RegExp(`alter\\s+table\\s+(?:only\\s+)?(?:public\\.)?${m[1]}\\s+enable\\s+row\\s+level\\s+security\\b`, 'i');
      if (!rlsRe.test(cleanSql)) hit(lineAt(content, m.index), 'supabase-rls-and-anon-lock', `Table ${m[1]} is missing ENABLE ROW LEVEL SECURITY.`);
    }
    for (const m of cleanSql.matchAll(/\balter\s+table\b[^;]*\bdisable\s+row\s+level\s+security\b/gi)) {
      hit(lineAt(content, m.index), 'supabase-rls-and-anon-lock', 'Never DISABLE ROW LEVEL SECURITY on Nota tables.');
    }
    for (const m of cleanSql.matchAll(/(?:^|;)\s*grant\b[^;]*\bto\s+[^;]*\banon\b/gi)) {
      hit(lineAt(content, m.index), 'supabase-rls-and-anon-lock', 'Never GRANT database privileges to anon.');
    }
    return;
  }

  if (!CODE_EXTS.has(ext)) return;

  // 3. Mock test dumps
  if (TEST_FILE_RE.test(relPath)) {
    const mocks = (content.match(MOCK_CALL_RE) || []).length;
    if (mocks >= 3 || (mocks >= 1 && lines.length > 120)) {
      hit(1, 'mock-test-dump', `Mock-heavy test file (${mocks} mock calls, ${lines.length} lines). Prefer real build/DB checks.`);
    }
  }

  // 4. Swallowed critical errors (try/catch around critical ops + chained .catch(() => {}) on critical statements)
  for (const m of content.matchAll(EMPTY_OR_COMMENT_CATCH_RE)) {
    const lookback = content.slice(Math.max(0, m.index - 1500), m.index);
    const tryIdx = lookback.lastIndexOf('try');
    const tryBody = tryIdx >= 0 ? lookback.slice(tryIdx) : '';
    const isTrulyEmpty = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(m[0]);
    if (CRITICAL_OP_RE.test(tryBody) || (isTrulyEmpty && /^(api|services)\//.test(relPath))) {
      hit(lineAt(content, m.index), 'swallowed-critical-error', 'Critical DB/auth/save error swallowed in empty or no-op catch block.');
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (!SILENT_CATCH_RE.test(lines[i])) continue;
    const beforeCatch = lines.slice(Math.max(0, i - 6), i + 1).join('\n').split(/\.catch\s*\(/)[0];
    const stmt = beforeCatch.slice(beforeCatch.lastIndexOf(';') + 1);
    if (CRITICAL_OP_RE.test(stmt)) {
      hit(i + 1, 'swallowed-critical-error', 'Critical DB/auth/API promise rejection silently swallowed with .catch(() => {}).');
    }
  }

  // 5. Stack scar: Unsanitized HTML injection in frontend rich-text code
  if (FRONTEND_RE.test(relPath) && relPath !== 'utils/sanitize.ts') {
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(lines[i])) continue;
      if (/\bdangerouslySetInnerHTML\b/.test(lines[i])) {
        hit(i + 1, 'unsanitized-html', 'Avoid dangerouslySetInnerHTML; sanitize note HTML via utils/sanitize.ts.');
      }
      const assign = lines[i].match(/\.innerHTML\s*=(?!=)\s*([^;]+)/);
      if (assign) {
        const rhs = assign[1].trim();
        const prior = [...lines.slice(Math.max(0, i - 10), i), lines[i].slice(0, assign.index)].join('\n');
        const safeVar = /^[A-Za-z_$][\w$]*$/.test(rhs)
          && new RegExp(`\\b(?:const|let|var)\\s+${rhs}\\s*=\\s*sanitizeHtml\\(`).test(prior);
        if (!/^(?:sanitizeHtml\(|['"`]{2})/.test(rhs) && !safeVar) {
          hit(i + 1, 'unsanitized-html', 'Direct .innerHTML assignment must pass through sanitizeHtml().');
        }
      }
    }
  }

  // 6. Stack scar: RLS & server-secret boundary
  if (FRONTEND_RE.test(relPath)) {
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(lines[i])) continue;
      const m = lines[i].match(/(?:^|[^A-Za-z0-9_])((?:VITE_)?(?:SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|SUPABASE_JWT_SECRET|GROQ_API_KEY))\b/);
      if (m) hit(i + 1, 'rls-and-secret-boundary', `Server secret "${m[1]}" must never appear in browser code.`);
    }
  } else if (relPath === 'api/routes.mjs') {
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(lines[i])) continue;
      if (/\b(?:serviceRoleKey|SUPABASE_SERVICE_ROLE_KEY)\b/.test(lines[i])) {
        hit(i + 1, 'rls-and-secret-boundary', 'api/routes.mjs must query with auth.userJwt so Postgres RLS + MFA stay enforced.');
      }
    }
  }
}

function isBugfixChange(mergeBase, forceBugfix) {
  if (forceBugfix) return true;
  const branch = process.env.GITHUB_HEAD_REF || git(['rev-parse', '--abbrev-ref', 'HEAD']) || '';
  const prTitle = process.env.PR_TITLE || '';
  if (prTitle && (/^(?:fix|bugfix|hotfix|sift)\b/i.test(prTitle) || (/\b(?:bug\s*fix|sift)\b/i.test(prTitle) && !/^(?:feat|add|docs|chore)\b/i.test(prTitle)))) {
    return true;
  }
  if (/(?:^|\/|-)(?:fix|bugfix|hotfix|sift)(?:$|\/|-)/i.test(branch) && !/\b(feat|feature|add)\b/i.test(branch)) return true;
  const subjects = (mergeBase ? git(['log', '--no-merges', '--format=%s', `${mergeBase}..HEAD`]) || '' : '').split('\n').filter(Boolean);
  return subjects.length > 0 && subjects.every(s => /^(?:fix|bugfix|hotfix)(?:\([^)]+\))?[:\s]/i.test(s));
}

function checkBugfixSize(mergeBase, forceBugfix, findings) {
  if (!mergeBase || !isBugfixChange(mergeBase, forceBugfix)) return;
  const perFile = [];
  for (const row of (git(['diff', '--numstat', '--no-renames', mergeBase]) || '').split('\n').filter(Boolean)) {
    const [add, del, file] = row.split('\t');
    if (file && add !== '-' && !DIFF_EXCLUDE_RE.test(file)) perFile.push({ file, net: Number(add) - Number(del) });
  }
  for (const file of (git(['ls-files', '--others', '--exclude-standard']) || '').split('\n').filter(Boolean)) {
    const full = path.join(ROOT, file);
    if (!DIFF_EXCLUDE_RE.test(file) && fs.existsSync(full) && fs.lstatSync(full).isFile()) {
      const text = fs.readFileSync(full, 'utf8');
      perFile.push({ file, net: text ? text.replace(/\n$/, '').split('\n').length : 0 });
    }
  }
  const totalNet = perFile.reduce((sum, x) => sum + x.net, 0);
  if (totalNet > BUGFIX_NET_LINE_LIMIT) {
    const top = perFile.sort((a, b) => b.net - a.net).slice(0, 5).map(x => `${x.file} (+${x.net})`).join(', ');
    findings.push({
      file: '(diff)',
      line: 1,
      rule: 'oversized-bugfix-diff',
      msg: `Bug-fix diff adds +${totalNet} net lines (limit: +${BUGFIX_NET_LINE_LIMIT}). Simplify root cause first. Top: ${top}`,
    });
  }
}

function main() {
  const startMs = Date.now();
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/slop-guard.mjs [--full] [--base <ref>] [--bugfix]');
    process.exit(0);
  }
  const fullMode = args.includes('--full');
  const forceBugfix = args.includes('--bugfix');
  const baseIdx = args.indexOf('--base');
  const explicitBase = baseIdx >= 0 ? args[baseIdx + 1] : null;
  if (baseIdx >= 0 && (!explicitBase || explicitBase.startsWith('-'))) {
    console.error('slop-guard: ERROR --base requires a git ref');
    process.exit(1);
  }

  const findings = [];
  checkFeatureMap(findings);

  let files = [];
  let modeLabel = 'full';
  if (fullMode) {
    files = getRepoFiles();
  } else {
    const baseRef = resolveBaseRef(explicitBase);
    const mergeBase = baseRef ? git(['merge-base', baseRef, 'HEAD']) : null;
    modeLabel = baseRef ? `diff vs ${baseRef}` : 'diff (working tree)';
    files = getDiffFiles(mergeBase);
    checkBugfixSize(mergeBase, forceBugfix, findings);
  }

  for (const file of files) checkFile(file, findings);

  const elapsed = Date.now() - startMs;
  if (findings.length > 0) {
    console.error(`slop-guard: FAIL (${findings.length} issue${findings.length === 1 ? '' : 's'}, ${modeLabel}, ${files.length} files, ${elapsed}ms)`);
    for (const f of findings) console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.msg}`);
    process.exit(1);
  }
  console.log(`slop-guard: PASS (${modeLabel}, ${files.length} files, feature-map ok, ${elapsed}ms)`);
}

main();
