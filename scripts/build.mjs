/**
 * Zero-bloat production static site builder for GitHub Pages (_site/).
 * - Minifies CSS and inlines it directly into index.html with an exact CSP SHA-256 hash
 *   (strict Content-Security-Policy with ZERO 'unsafe-inline' AND zero render-blocking CSS!)
 * - Minifies js/theme-init.js
 * - Bundles and minifies js/app.js (single ESM entry, zero JS waterfall)
 * - Minifies lazy-loaded locale modules (js/locales/{en,zh,ko,vi}.js)
 * - Copies PWA, SEO, GEO/LLMO assets and generates a matching sw.js precache manifest
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const OUT = path.join(ROOT, '_site');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'js', 'locales'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });

function runEsbuild(args) {
  execFileSync('npx', ['-y', 'esbuild', ...args], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

// 1. Minify CSS and compute SHA-256 CSP hash
const tmpCss = path.join(OUT, '_styles.min.css');
runEsbuild(['css/styles.css', '--minify', `--outfile=${tmpCss}`]);
const minifiedCss = fs.readFileSync(tmpCss, 'utf8').trim();
fs.unlinkSync(tmpCss);
const cssHash = crypto.createHash('sha256').update(minifiedCss, 'utf8').digest('base64');

// 2. Minify synchronous theme bootstrapper and compute SHA-256 CSP hash
const tmpTheme = path.join(OUT, '_theme.min.js');
runEsbuild(['js/theme-init.js', '--minify', '--charset=utf8', `--outfile=${tmpTheme}`]);
const minifiedThemeJs = fs.readFileSync(tmpTheme, 'utf8').trim();
fs.unlinkSync(tmpTheme);
const themeHash = crypto.createHash('sha256').update(minifiedThemeJs, 'utf8').digest('base64');

// 3. Bundle + minify main app (keep ./locales/*.js external so non-default languages stay lazy!)
runEsbuild([
  'js/app.js',
  '--bundle',
  '--format=esm',
  '--minify',
  '--charset=utf8',
  '--external:./locales/*.js',
  `--outfile=${path.join(OUT, 'js', 'app.js')}`,
]);

// 4. Minify lazy locale chunks
for (const lang of ['en', 'zh', 'ko', 'vi']) {
  runEsbuild([
    `js/locales/${lang}.js`,
    '--format=esm',
    '--minify',
    '--charset=utf8',
    `--outfile=${path.join(OUT, 'js', 'locales', `${lang}.js`)}`,
  ]);
}

// 5. Produce production index.html with inlined minified CSS & theme script + exact SHA-256 CSP hashes
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
html = html.replace(
  "script-src 'self'; style-src 'self';",
  `script-src 'self' 'sha256-${themeHash}'; style-src 'self' 'sha256-${cssHash}';`
);
html = html.replace(
  '<script src="./js/theme-init.js"></script>',
  `<script>${minifiedThemeJs}</script>`
);
html = html.replace(
  '<link rel="stylesheet" href="./css/styles.css">',
  `<style>${minifiedCss}</style>`
);
html = html.replace(
  /\s*<link rel="modulepreload" href="\.\/js\/(?!app\.js)[^"]+">/g,
  ''
);
fs.writeFileSync(path.join(OUT, 'index.html'), html, 'utf8');

// 6. Copy static root files and assets
for (const file of [
  'manifest.webmanifest',
  'robots.txt',
  'sitemap.xml',
  'llms.txt',
  'llms-full.txt',
]) {
  fs.copyFileSync(path.join(ROOT, file), path.join(OUT, file));
}

for (const asset of fs.readdirSync(path.join(ROOT, 'assets'))) {
  fs.copyFileSync(path.join(ROOT, 'assets', asset), path.join(OUT, 'assets', asset));
}

// 7. Generate production sw.js precaching the bundled files
const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const prodShell = [
  './',
  './index.html',
  './js/app.js',
  './js/locales/en.js',
  './js/locales/zh.js',
  './js/locales/ko.js',
  './js/locales/vi.js',
  './manifest.webmanifest',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/badge-monochrome.png',
];
const prodSw = swSource.replace(
  /const APP_SHELL = \[[\s\S]*?\];/,
  `const APP_SHELL = ${JSON.stringify(prodShell, null, 2)};`
);
fs.writeFileSync(path.join(OUT, 'sw.js'), prodSw, 'utf8');

console.log(`Built production _site/ successfully (CSS SHA-256: ${cssHash}).`);
