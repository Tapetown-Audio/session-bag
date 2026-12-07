/**
 * Node.js filesystem runner for `@tapetown-audio/session-bag`.
 * Uses streaming `node:crypto` SHA-256 so multi-gigabyte multitrack WAVs hash
 * with constant memory overhead. Non-destructive: never modifies audio files.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseAudioHeader } from "./wav.js";
import {
  auditSessionHygiene,
  generateSessionInfoMarkdown,
  LOSSLESS_AUDIO_EXTS,
} from "./hygiene.js";
import {
  createBagFiles,
  isBagTagFile,
  parseBagInfoTxt,
  verifyBagEntries,
} from "./bagit.js";

const HEADER_READ_BYTES = 65536;

/**
 * Stream a file on disk and compute its lowercase SHA-256 hex digest.
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export function hashFileNode(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectPromise);
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

/**
 * Read up to `maxBytes` from the beginning of a file for fast audio header inspection.
 * @param {string} filePath
 * @param {number} [maxBytes=65536]
 * @returns {Promise<Uint8Array>}
 */
export async function readFileHead(filePath, maxBytes = HEADER_READ_BYTES) {
  const fh = await open(filePath, "r");
  try {
    const info = await fh.stat();
    const len = Math.min(info.size, maxBytes);
    const buf = new Uint8Array(len);
    if (len > 0) {
      await fh.read(buf, 0, len, 0);
    }
    return buf;
  } finally {
    await fh.close();
  }
}

function getExtLower(relPath) {
  const base = relPath.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

/**
 * Recursively walk a directory and return sorted file descriptors `{ absPath, relPath, size }`.
 * Skips `.git` metadata directories automatically.
 * @param {string} rootDir
 * @returns {Promise<Array<{ absPath: string, relPath: string, size: number }>>}
 */
export async function walkDirectory(rootDir) {
  const absRoot = resolve(rootDir);
  const rootStat = await stat(absRoot);
  if (!rootStat.isDirectory()) {
    throw new Error(`Not a directory: ${absRoot}`);
  }

  const results = [];

  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const absPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath);
      } else if (entry.isFile()) {
        const info = await stat(absPath);
        const relPath = relative(absRoot, absPath).split("\\").join("/");
        results.push({ absPath, relPath, size: info.size });
      }
    }
  }

  await walk(absRoot);
  results.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return results;
}

/**
 * Inspect WAV/AIFF headers for lossless audio files in a scanned file list.
 */
async function attachAudioHeaders(scannedFiles) {
  const out = [];
  for (const f of scannedFiles) {
    let wavInfo = null;
    const ext = getExtLower(f.relPath);
    if (ext === ".wav" || ext === ".bwf" || ext === ".aif" || ext === ".aiff") {
      try {
        const head = await readFileHead(f.absPath, HEADER_READ_BYTES);
        wavInfo = parseAudioHeader(head, f.size);
      } catch (err) {
        wavInfo = { valid: false, format: ext.toUpperCase().slice(1), error: err.message };
      }
    }
    out.push({ ...f, wavInfo });
  }
  return out;
}

/**
 * Audit a DAW session folder for NARAS / Recording Academy P&E Wing archival readiness
 * and generate a SESSION_INFO.md preview without writing any files.
 *
 * @param {string} dirPath
 * @param {object} [options]
 * @param {object} [options.metadata]
 */
export async function checkDirectory(dirPath, options = {}) {
  const absRoot = resolve(dirPath);
  const allFiles = await walkDirectory(absRoot);
  const payloadFiles = allFiles.filter((f) => !isBagTagFile(f.relPath));
  const withHeaders = await attachAudioHeaders(payloadFiles);
  const hygiene = auditSessionHygiene(withHeaders);
  const sessionInfoPreview = generateSessionInfoMarkdown(options.metadata || {}, hygiene, null);

  return {
    directory: absRoot,
    hygiene,
    sessionInfoPreview,
  };
}

/**
 * Non-destructively seal a session folder:
 * - Audits NARAS archival hygiene
 * - Computes streaming SHA-256 digests for every payload file
 * - Writes `bagit.txt`, `bag-info.txt`, `manifest-sha256.txt`, and `SESSION_INFO.md`
 *   without touching or moving any audio files.
 *
 * @param {string} dirPath
 * @param {object} [options]
 * @param {object} [options.metadata]
 * @param {boolean} [options.dryRun=false]
 * @param {(progress: { current: number, total: number, relPath: string }) => void} [options.onProgress]
 */
export async function sealDirectory(dirPath, options = {}) {
  const absRoot = resolve(dirPath);
  const allFiles = await walkDirectory(absRoot);
  const payloadFiles = allFiles.filter((f) => !isBagTagFile(f.relPath));
  const withHeaders = await attachAudioHeaders(payloadFiles);
  const hygiene = auditSessionHygiene(withHeaders);

  const hashedEntries = [];
  for (let i = 0; i < withHeaders.length; i++) {
    const file = withHeaders[i];
    if (typeof options.onProgress === "function") {
      options.onProgress({ current: i + 1, total: withHeaders.length, relPath: file.relPath });
    }
    const sha256 = await hashFileNode(file.absPath);
    hashedEntries.push({
      relPath: file.relPath,
      size: file.size,
      sha256,
      wavInfo: file.wavInfo,
    });
  }

  const bagFiles = createBagFiles({
    entries: hashedEntries,
    metadata: options.metadata || {},
    hygieneReport: hygiene,
  });

  const filesWritten = [];
  if (!options.dryRun) {
    const writes = [
      ["bagit.txt", bagFiles.bagitTxt],
      ["bag-info.txt", bagFiles.bagInfoTxt],
      ["manifest-sha256.txt", bagFiles.manifestSha256Txt],
      ["SESSION_INFO.md", bagFiles.sessionInfoMd],
    ];
    for (const [name, content] of writes) {
      const target = join(absRoot, name);
      await writeFile(target, content, "utf8");
      filesWritten.push(name);
    }
  }

  return {
    directory: absRoot,
    filesWritten,
    payloadCount: bagFiles.payloadCount,
    payloadOctets: bagFiles.payloadOctets,
    payloadOxum: bagFiles.payloadOxum,
    hygiene,
    entries: hashedEntries,
    bagFiles,
  };
}

/**
 * Verify a sealed session folder against its `manifest-sha256.txt`.
 * Catches bit-rot (`CORRUPTED`), deleted files (`MISSING`), and added files (`UNTRACKED`).
 *
 * @param {string} dirPath
 * @param {object} [options]
 * @param {boolean} [options.allowUntracked=false]
 * @param {(progress: { current: number, total: number, relPath: string }) => void} [options.onProgress]
 */
export async function verifyDirectory(dirPath, options = {}) {
  const absRoot = resolve(dirPath);
  const manifestPath = join(absRoot, "manifest-sha256.txt");

  let manifestText;
  try {
    manifestText = await readFile(manifestPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return {
        directory: absRoot,
        ok: false,
        status: "FAIL",
        error: "Missing manifest-sha256.txt in target directory",
        bagInfo: null,
        summary: { totalManifest: 0, passed: 0, corrupted: 0, missing: 0, untracked: 0, parseErrors: 0 },
        passed: [],
        corrupted: [],
        missing: [],
        untracked: [],
        parseErrors: [],
        results: [],
      };
    }
    throw err;
  }

  let bagInfo = null;
  try {
    const bagInfoText = await readFile(join(absRoot, "bag-info.txt"), "utf8");
    bagInfo = parseBagInfoTxt(bagInfoText);
  } catch {
    bagInfo = null;
  }

  const allFiles = await walkDirectory(absRoot);
  const actualPayloadFiles = allFiles.filter((f) => !isBagTagFile(f.relPath));

  const actualEntries = [];
  for (let i = 0; i < actualPayloadFiles.length; i++) {
    const f = actualPayloadFiles[i];
    if (typeof options.onProgress === "function") {
      options.onProgress({ current: i + 1, total: actualPayloadFiles.length, relPath: f.relPath });
    }
    const sha256 = await hashFileNode(f.absPath);
    actualEntries.push({
      relPath: f.relPath,
      size: f.size,
      sha256,
    });
  }

  const verification = verifyBagEntries({
    manifestText,
    actualEntries,
    allowUntracked: Boolean(options.allowUntracked),
  });

  return {
    directory: absRoot,
    bagInfo,
    ...verification,
  };
}
