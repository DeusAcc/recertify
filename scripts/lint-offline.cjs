#!/usr/bin/env node
// Offline lint: runs @forge/lint's client-side linters and @forge/manifest schema validation bundled
// with the installed @forge/cli, without `forge login`. (`forge lint` itself needs an authenticated
// Atlassian account: see docs/judges.md.) Usage: node scripts/lint-offline.cjs
const path = require('path');
const fs = require('fs');
const local = path.join(__dirname, '..', 'node_modules', '@forge', 'cli', 'node_modules');
const globalCli = path.join(require('os').homedir(), '.npm-global', 'lib', 'node_modules', '@forge', 'cli', 'node_modules');
const base = fs.existsSync(local) ? local : globalCli;
const req = (m) => require(path.join(base, m));
const { lint, problemCount, reportLintResults } = req('@forge/lint');
const manifestPkg = req('@forge/manifest');
const yaml = req('yaml');

const root = path.join(__dirname, '..');
process.chdir(root);

// Feature-gate service stub: every gate off, no runtime deprecated (matches a default, logged-out CLI).
const statsig = new Proxy({}, { get: (_, k) => async () => (k === 'getDeprecatedRuntimes' ? [] : false) });
const out = [];
const logger = {
  info: (m) => out.push(String(m)),
  warn: (m) => out.push(String(m)),
  error: (m) => out.push(String(m)),
  debug: () => {},
  trace: () => {},
};

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : /\.(js|jsx|ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

(async () => {
  const schema = await manifestPkg.validate(false, path.join(root, 'manifest.yml')).catch((e) => ({ success: false, errors: [{ message: e.message }] }));
  console.log(`Manifest schema validation: ${schema.success ? 'OK' : 'FAILED'}`);
  for (const e of schema.errors || []) console.log(`  - ${e.message}${e.reference ? ` (${e.reference})` : ''}${e.line ? ` line ${e.line}` : ''}`);

  const manifest = yaml.parse(fs.readFileSync(path.join(root, 'manifest.yml'), 'utf8'));
  const files = walk(path.join(root, 'src'));
  const results = await lint(files, manifest, 'development', logger, statsig, { linter: { mode: 'client-side' } });
  reportLintResults(logger, results, true);
  console.log(out.join('\n'));
  const count = problemCount(results);
  console.log(`Client-side lint: ${count.errors} error(s), ${count.warnings} warning(s)`);
  process.exit(count.errors || !schema.success ? 1 : 0);
})();
