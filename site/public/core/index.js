/**
 * @tapetown-audio/session-bag (Browser & Universal ESM Entry)
 * Zero-dependency RFC 8493 BagIt SHA-256 archiver, bit-rot verifier,
 * and Recording Academy P&E Wing / NARAS session hygiene auditor.
 */

export {
  parseWavHeader,
  parseAiffHeader,
  parseAudioHeader,
  buildSyntheticWav,
} from "./wav.js";

export {
  sha256Hex,
  sha256FallbackHex,
} from "./hash.js";

export {
  LOSSLESS_AUDIO_EXTS,
  LOSSY_AUDIO_EXTS,
  DAW_PROJECT_EXTS,
  normalizePath,
  isJunkPath,
  isReferenceMixCandidate,
  formatBytes,
  formatDuration,
  auditSessionHygiene,
  generateSessionInfoMarkdown,
} from "./hygiene.js";

export {
  BAGIT_VERSION,
  BAGIT_ENCODING,
  BAG_SOFTWARE_AGENT,
  BAGIT_TAG_FILES,
  isBagTagFile,
  encodeBagPath,
  decodeBagPath,
  formatBagitTxt,
  formatBagInfoTxt,
  parseBagInfoTxt,
  toManifestPayloadPath,
  formatManifestSha256,
  parseManifestSha256,
  createBagFiles,
  verifyBagEntries,
} from "./bagit.js";
