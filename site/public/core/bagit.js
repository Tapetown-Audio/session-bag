/**
 * RFC 8493 BagIt v1.0 manifest generator, parser, and SHA-256 verifier.
 * Supports both standard BagIt `data/` directory bags and non-destructive
 * in-place DAW session folders.
 * Zero dependencies; runs identically in Node.js and modern browsers.
 */

import { generateSessionInfoMarkdown, normalizePath } from "./hygiene.js";

export const BAGIT_VERSION = "1.0";
export const BAGIT_ENCODING = "UTF-8";
export const BAG_SOFTWARE_AGENT = "@tapetown-audio/session-bag/1.0.0 (https://archive.tapetownstudio.com/)";

/**
 * Root-level BagIt control and archive metadata files excluded from payload hashing.
 */
export const BAGIT_TAG_FILES = new Set([
  "bagit.txt",
  "bag-info.txt",
  "manifest-sha256.txt",
  "tagmanifest-sha256.txt",
  "fetch.txt",
  "SESSION_INFO.md",
]);

/**
 * Returns true if a relative path is one of the root-level BagIt control/metadata files.
 * @param {string} relPath
 * @returns {boolean}
 */
export function isBagTagFile(relPath) {
  const norm = normalizePath(relPath);
  if (norm.includes("/")) return false;
  return BAGIT_TAG_FILES.has(norm);
}

/**
 * Percent-encode a path per RFC 8493 Section 2.1.3 (%, CR, LF).
 * @param {string} relPath
 * @returns {string}
 */
export function encodeBagPath(relPath) {
  return normalizePath(relPath)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

/**
 * Decode an RFC 8493 percent-encoded manifest path.
 * @param {string} encoded
 * @returns {string}
 */
export function decodeBagPath(encoded) {
  return String(encoded || "")
    .replace(/%0A/gi, "\n")
    .replace(/%0D/gi, "\r")
    .replace(/%25/g, "%")
    .replace(/\\/g, "/");
}

/**
 * Generate RFC 8493 Section 2.1.1 compliant `bagit.txt`.
 * @returns {string}
 */
export function formatBagitTxt() {
  return `BagIt-Version: ${BAGIT_VERSION}\nTag-File-Character-Encoding: ${BAGIT_ENCODING}\n`;
}

function sanitizeBagInfoValue(value) {
  return String(value ?? "")
    .replace(/\r?\n+/g, " ")
    .trim();
}

function formatBagInfoField(label, value) {
  const clean = sanitizeBagInfoValue(value);
  if (!clean) return null;
  const line = `${label}: ${clean}`;
  if (line.length <= 79) return line;
  // RFC 8493 Section 2.2.2 continuation lines begin with linear whitespace
  const out = [];
  let remaining = clean;
  const firstBudget = Math.max(20, 79 - label.length - 2);
  let firstChunk = remaining.slice(0, firstBudget);
  out.push(`${label}: ${firstChunk}`);
  remaining = remaining.slice(firstBudget);
  while (remaining.length > 0) {
    out.push(` ${remaining.slice(0, 78)}`);
    remaining = remaining.slice(78);
  }
  return out.join("\n");
}

/**
 * Generate RFC 8493 Section 2.2.2 compliant `bag-info.txt`.
 * @param {object} meta
 * @returns {string}
 */
export function formatBagInfoTxt(meta = {}) {
  const baggingDate = (meta.baggingDate || meta.date || new Date().toISOString().slice(0, 10)).trim();
  const payloadOctets = Number(meta.payloadOctets) || 0;
  const payloadCount = Number(meta.payloadCount) || 0;
  const oxum = `${payloadOctets}.${payloadCount}`;

  const fields = [
    ["Source-Organization", meta.sourceOrganization || meta.studio || ""],
    ["Bagging-Date", baggingDate],
    ["Payload-Oxum", oxum],
    ["External-Identifier", meta.externalIdentifier || ""],
    ["Artist", meta.artist || ""],
    ["Project", meta.project || ""],
    ["Engineer", meta.engineer || ""],
    ["Studio", meta.studio || ""],
    ["BPM", meta.bpm || ""],
    ["Bag-Software-Agent", meta.softwareAgent || BAG_SOFTWARE_AGENT],
    ["Internal-Sender-Description", meta.notes || ""],
  ];

  const lines = [];
  for (const [label, value] of fields) {
    const formatted = formatBagInfoField(label, value);
    if (formatted) lines.push(formatted);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Parse RFC 8493 `bag-info.txt` into a map of tag labels to values.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseBagInfoTxt(text) {
  const result = {};
  if (!text) return result;
  const rawLines = String(text).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  let lastKey = null;
  for (const line of rawLines) {
    if (!line.trim()) continue;
    if ((line.startsWith(" ") || line.startsWith("\t")) && lastKey) {
      result[lastKey] = `${result[lastKey]} ${line.trim()}`.trim();
      continue;
    }
    const idx = line.indexOf(":");
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      result[key] = result[key] ? `${result[key]}; ${val}` : val;
      lastKey = key;
    }
  }
  return result;
}

/**
 * Convert a payload relative path into an RFC 8493 `data/<relpath>` manifest path
 * without double-prefixing if the path already starts with `data/`.
 * @param {string} relPath
 * @returns {string}
 */
export function toManifestPayloadPath(relPath) {
  const norm = normalizePath(relPath);
  if (norm.startsWith("data/")) return norm;
  return `data/${norm}`;
}

/**
 * Format an RFC 8493 `manifest-sha256.txt` from hashed payload entries.
 * Each line uses `<64-hex-sha256>  data/<relpath>`.
 *
 * @param {Array<{ relPath: string, sha256: string }>} entries
 * @returns {string}
 */
export function formatManifestSha256(entries) {
  const normalized = (entries || [])
    .filter((e) => !isBagTagFile(e.relPath))
    .map((e) => ({
      manifestPath: toManifestPayloadPath(e.relPath),
      sha256: String(e.sha256).toLowerCase(),
    }))
    .sort((a, b) => (a.manifestPath < b.manifestPath ? -1 : a.manifestPath > b.manifestPath ? 1 : 0));

  const lines = normalized.map((e) => `${e.sha256}  ${encodeBagPath(e.manifestPath)}`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/**
 * Parse an RFC 8493 `manifest-sha256.txt` file.
 * Accepts standard two-space separation, single space/tab separation, or GNU `*` binary prefix.
 *
 * @param {string} text
 * @returns {{ entries: Array<{ path: string, sha256: string, lineNumber: number }>, errors: Array<{ lineNumber: number, raw: string, reason: string }> }}
 */
export function parseManifestSha256(text) {
  const entries = [];
  const errors = [];
  const lines = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const match = raw.match(/^([0-9a-fA-F]{64})[ \t]+\*?(.+)$/);
    if (!match) {
      errors.push({
        lineNumber: i + 1,
        raw,
        reason: "Malformed manifest line (expected 64-character SHA-256 hex digest followed by file path)",
      });
      continue;
    }
    const sha256 = match[1].toLowerCase();
    const filePath = decodeBagPath(match[2].trim());
    entries.push({
      path: normalizePath(filePath),
      sha256,
      lineNumber: i + 1,
    });
  }

  return { entries, errors };
}

/**
 * Build all 4 archival control files (`bagit.txt`, `bag-info.txt`, `manifest-sha256.txt`,
 * and `SESSION_INFO.md`) from hashed payload entries, studio metadata, and optional hygiene report.
 *
 * @param {object} params
 * @param {Array<{ relPath: string, size: number, sha256: string }>} params.entries
 * @param {object} [params.metadata]
 * @param {object} [params.hygieneReport]
 */
export function createBagFiles({ entries, metadata = {}, hygieneReport = null }) {
  const payloadEntries = (entries || []).filter((e) => !isBagTagFile(e.relPath));
  let payloadOctets = 0;
  for (const e of payloadEntries) {
    payloadOctets += Number(e.size) || 0;
  }
  const payloadCount = payloadEntries.length;

  const bagitTxt = formatBagitTxt();
  const bagInfoTxt = formatBagInfoTxt({
    ...metadata,
    payloadOctets,
    payloadCount,
  });
  const manifestSha256Txt = formatManifestSha256(payloadEntries);
  const sessionInfoMd = generateSessionInfoMarkdown(metadata, hygieneReport, {
    payloadOctets,
    payloadCount,
  });

  return {
    bagitTxt,
    bagInfoTxt,
    manifestSha256Txt,
    sessionInfoMd,
    payloadOctets,
    payloadCount,
    payloadOxum: `${payloadOctets}.${payloadCount}`,
  };
}

/**
 * Verify hashed files on disk (or in a dropped browser folder) against `manifest-sha256.txt`.
 * Automatically resolves both standard RFC 8493 `data/` folders and non-destructive
 * in-place session folders.
 *
 * @param {object} params
 * @param {string} params.manifestText
 * @param {Array<{ relPath: string, size?: number, sha256: string }>} params.actualEntries
 * @param {boolean} [params.allowUntracked=false]
 */
export function verifyBagEntries({ manifestText, actualEntries, allowUntracked = false }) {
  const parsed = parseManifestSha256(manifestText);
  const actualPayload = (actualEntries || [])
    .map((e) => ({
      relPath: normalizePath(e.relPath),
      size: Number(e.size) || 0,
      sha256: String(e.sha256 || "").toLowerCase(),
    }))
    .filter((e) => !isBagTagFile(e.relPath));

  // Build lookup tables for exact match and in-place data/-prefixed match
  const byExactPath = new Map();
  const byDataPrefixedPath = new Map();
  for (const item of actualPayload) {
    byExactPath.set(item.relPath, item);
    if (!item.relPath.startsWith("data/")) {
      byDataPrefixedPath.set(`data/${item.relPath}`, item);
    }
  }

  const matchedActualPaths = new Set();
  const passed = [];
  const corrupted = [];
  const missing = [];
  const untracked = [];
  const results = [];

  for (const expected of parsed.entries) {
    let actual = byExactPath.get(expected.path);
    if (!actual && expected.path.startsWith("data/")) {
      actual = byDataPrefixedPath.get(expected.path);
    }

    if (!actual) {
      const record = {
        status: "MISSING",
        manifestPath: expected.path,
        actualPath: null,
        expectedSha256: expected.sha256,
        actualSha256: null,
        size: null,
      };
      missing.push(record);
      results.push(record);
      continue;
    }

    matchedActualPaths.add(actual.relPath);
    if (actual.sha256 === expected.sha256) {
      const record = {
        status: "PASS",
        manifestPath: expected.path,
        actualPath: actual.relPath,
        expectedSha256: expected.sha256,
        actualSha256: actual.sha256,
        size: actual.size,
      };
      passed.push(record);
      results.push(record);
    } else {
      const record = {
        status: "CORRUPTED",
        manifestPath: expected.path,
        actualPath: actual.relPath,
        expectedSha256: expected.sha256,
        actualSha256: actual.sha256,
        size: actual.size,
      };
      corrupted.push(record);
      results.push(record);
    }
  }

  for (const actual of actualPayload) {
    if (!matchedActualPaths.has(actual.relPath)) {
      const record = {
        status: "UNTRACKED",
        manifestPath: null,
        actualPath: actual.relPath,
        expectedSha256: null,
        actualSha256: actual.sha256,
        size: actual.size,
      };
      untracked.push(record);
      results.push(record);
    }
  }

  const ok =
    parsed.errors.length === 0 &&
    parsed.entries.length > 0 &&
    corrupted.length === 0 &&
    missing.length === 0 &&
    (allowUntracked || untracked.length === 0);

  return {
    ok,
    status: ok ? "PASS" : "FAIL",
    summary: {
      totalManifest: parsed.entries.length,
      passed: passed.length,
      corrupted: corrupted.length,
      missing: missing.length,
      untracked: untracked.length,
      parseErrors: parsed.errors.length,
    },
    passed,
    corrupted,
    missing,
    untracked,
    parseErrors: parsed.errors,
    results,
  };
}
