import { cpSync, rmSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const coreSrc = resolve(repoRoot, "packages/core/src");
const targetCoreDir = resolve(__dirname, "public/core");

const BROWSER_MODULES = [
  "index.js",
  "bagit.js",
  "hash.js",
  "hygiene.js",
  "wav.js",
];

if (!existsSync(coreSrc)) {
  throw new Error(`Missing session-bag core source directory: ${coreSrc}`);
}

rmSync(targetCoreDir, { recursive: true, force: true });
mkdirSync(targetCoreDir, { recursive: true });

for (const filename of BROWSER_MODULES) {
  const srcPath = resolve(coreSrc, filename);
  if (!existsSync(srcPath)) {
    throw new Error(`Missing browser core module: ${srcPath}`);
  }
  const source = readFileSync(srcPath, "utf8");
  if (/\bfrom\s+["']node:/.test(source)) {
    throw new Error(`Browser core module ${filename} must not import node:* built-ins`);
  }
  cpSync(srcPath, resolve(targetCoreDir, filename));
}

console.log(`Synced @tapetown-audio/session-bag browser ESM modules (${BROWSER_MODULES.length} files) -> ${targetCoreDir}`);
