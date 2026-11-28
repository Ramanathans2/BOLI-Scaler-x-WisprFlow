// Bundles tests/*.test.ts with esbuild (already installed with Vite) and runs them with Node's built-in test runner.
import { build } from 'esbuild';
import { readdirSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Outside node_modules: the Node test runner skips files under node_modules
const outdir = join(tmpdir(), 'boli-tests');
mkdirSync(outdir, { recursive: true });
const entries = readdirSync('tests').filter(f => f.endsWith('.test.ts')).map(f => join('tests', f));
await build({ entryPoints: entries, bundle: true, platform: 'node', format: 'esm', outdir,
  // CommonJS packages (xlsx) call require() for Node built-ins
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, jsx: 'automatic', logLevel: 'error' });
// node --test treats arguments as globs, so use forward slashes on Windows
const files = entries.map(e => join(outdir, e.replace(/^tests[\\/]/, '').replace(/\.ts$/, '.js')).replace(/\\/g, '/'));
const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
