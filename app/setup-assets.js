const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const vendorDir = path.join(__dirname, 'renderer', 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// Copy Three.js ESM module files
const threeBuild = path.join(root, 'node_modules', 'three', 'build');
if (fs.existsSync(threeBuild)) {
  const dst = path.join(vendorDir, 'three');
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ['three.module.js', 'three.core.js']) {
    const srcFile = path.join(threeBuild, f);
    if (fs.existsSync(srcFile)) fs.copyFileSync(srcFile, path.join(dst, f));
  }
}

// Copy MediaPipe tasks-vision bundle & WASM files
const mpRoot = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision');
if (fs.existsSync(mpRoot)) {
  const mpDst = path.join(vendorDir, 'mediapipe');
  fs.mkdirSync(mpDst, { recursive: true });
  for (const f of ['vision_bundle.mjs', 'vision_bundle.cjs']) {
    const srcFile = path.join(mpRoot, f);
    if (fs.existsSync(srcFile)) fs.copyFileSync(srcFile, path.join(mpDst, f));
  }
  copyDir(path.join(mpRoot, 'wasm'), path.join(mpDst, 'wasm'));
}
console.log('[setup-assets] Copied vendor assets to app/renderer/vendor');
