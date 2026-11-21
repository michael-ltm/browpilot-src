// Builds the self-contained Browpilot tarball for the OpsPanel plugin catalog:
// the same package as build-dist-package.mjs, but with every runtime dependency
// bundled in, so the catalog's single sha256 covers all code that runs and
// `npm install --ignore-scripts` fetches nothing else.
// Run: node --import tsx scripts/build-plugin.mjs
// Output: artifacts/plugin/browpilot-<version>.tgz and its sha256.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import esbuild from 'esbuild';

execSync('node --import tsx scripts/build-dist-package.mjs', { stdio: 'inherit' });

const OUT = 'dist-pkg';
// ws loads these optional native speed-ups inside try/catch; leave them out.
const OPTIONAL = ['bufferutil', 'utf-8-validate'];
// Bundled CommonJS dependencies (ws) call require(); give the ESM bundle one.
const requireShim = "import { createRequire as __bpCreateRequire } from 'node:module'; const require = __bpCreateRequire(import.meta.url);";

await esbuild.build({
  entryPoints: ['packages/mcp-server/src/index.ts'],
  outfile: `${OUT}/dist/mcp.js`,
  bundle: true, platform: 'node', format: 'esm', target: 'node20',
  external: OPTIONAL, banner: { js: `#!/usr/bin/env node\n${requireShim}` },
});
await esbuild.build({
  entryPoints: ['packages/broker/src/index.ts'],
  outfile: `${OUT}/dist/broker.js`,
  bundle: true, platform: 'node', format: 'esm', target: 'node20',
  external: OPTIONAL, banner: { js: requireShim },
});
chmodSync(`${OUT}/dist/mcp.js`, 0o755);

const pkg = JSON.parse(readFileSync(`${OUT}/package.json`, 'utf8'));
pkg.dependencies = {};
writeFileSync(`${OUT}/package.json`, JSON.stringify(pkg, null, 2) + '\n');

mkdirSync('artifacts/plugin', { recursive: true });
const packed = execSync(`npm pack ./${OUT} --pack-destination artifacts/plugin --json`, { encoding: 'utf8' });
const file = `artifacts/plugin/${JSON.parse(packed)[0].filename}`;
const target = `artifacts/plugin/browpilot-${pkg.version}.tgz`;
renameSync(file, target);
const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex');
writeFileSync(`${target}.sha256`, `${sha256}  browpilot-${pkg.version}.tgz\n`);
console.log(JSON.stringify({ file: target, version: pkg.version, sha256 }));
