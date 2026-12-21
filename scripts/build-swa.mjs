// Builds the Static Web Apps layout: swa/site (pages) and api (one bundled function).
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';

execSync('node node_modules/vite/bin/vite.js build', { stdio: 'inherit', env: { ...process.env, VITE_AUTH_BASE: '/api/auth' } });
rmSync('swa/site', { recursive: true, force: true });
cpSync('web/dist', 'swa/site', { recursive: true });
cpSync('swa/staticwebapp.config.json', 'swa/site/staticwebapp.config.json');

rmSync('api/dist', { recursive: true, force: true });
await build({
  entryPoints: ['server/src/functions.ts'],
  outfile: 'api/dist/fn/index.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['@azure/functions'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
rmSync('api/config', { recursive: true, force: true });
cpSync('config', 'api/config', { recursive: true });
console.log('Static Web Apps build ready: swa/site and api');
