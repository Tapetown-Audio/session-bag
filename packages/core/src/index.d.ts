export interface AudioHeaderInfo {
  valid: boolean;
  format: string;
  sampleRate?: number;
  channels?: number;
  bitDepth?: number;
  isFloat?: boolean;
  blockAlign?: number;
  dataSize?: number | null;
  durationSec?: number | null;
  hasBext?: boolean;
  error?: string;
}

export interface SyntheticWavOptions {
  sampleRate?: number;
  channels?: number;
  bitDepth?: number;
  durationSec?: number;
  frequencyHz?: number;
  amplitude?: number;
}

export interface SessionFileEntry {
  relPath: string;
  size: number;
  wavInfo?: AudioHeaderInfo | null;
}

export interface HashedFileEntry extends SessionFileEntry {
  sha256: string;
}

export interface HygieneCheck {
  id: string;
  title: string;
  status: "PASS" | "WARN" | "FAIL";
  detail: string;
  items: string[];
}

export interface HygieneAuditReport {
  status: "PASS" | "WARN" | "FAIL";
  checks: HygieneCheck[];
  counts: {
    pass: number;
    warn: number;
    fail: number;
    totalFiles: number;
    totalBytes: number;
    losslessCount: number;
    lossyCount: number;
    dawProjectCount: number;
    referenceMixCount: number;
    stemCount: number;
    junkCount: number;
  };
  audioSummary: {
    sampleRates: number[];
    bitDepths: string[];
    formats: string[];
    channels: number[];
    maxDurationSec: number | null;
    referenceMixes: string[];
  };
  files: SessionFileEntry[];
}

export interface BagMetadata {
  sourceOrganization?: string;
  baggingDate?: string;
  date?: string;
  payloadOctets?: number;
  payloadCount?: number;
  externalIdentifier?: string;
  artist?: string;
  project?: string;
  engineer?: string;
  studio?: string;
  bpm?: string;
  notes?: string;
  softwareAgent?: string;
}

export interface ManifestEntry {
  path: string;
  sha256: string;
  lineNumber: number;
}

export interface ManifestParseError {
  lineNumber: number;
  raw: string;
  reason: string;
}

export interface ParsedManifest {
  entries: ManifestEntry[];
  errors: ManifestParseError[];
}

export interface CreatedBagFiles {
  bagitTxt: string;
  bagInfoTxt: string;
  manifestSha256Txt: string;
  sessionInfoMd: string;
  payloadOctets: number;
  payloadCount: number;
  payloadOxum: string;
}

export interface VerificationItem {
  status: "PASS" | "CORRUPTED" | "MISSING" | "UNTRACKED";
  manifestPath: string | null;
  actualPath: string | null;
  expectedSha256: string | null;
  actualSha256: string | null;
  size: number | null;
}

export interface VerificationReport {
  ok: boolean;
  status: "PASS" | "FAIL";
  error?: string;
  summary: {
    totalManifest: number;
    passed: number;
    corrupted: number;
    missing: number;
    untracked: number;
    parseErrors: number;
  };
  passed: VerificationItem[];
  corrupted: VerificationItem[];
  missing: VerificationItem[];
  untracked: VerificationItem[];
  parseErrors: ManifestParseError[];
  results: VerificationItem[];
}

export interface DirectoryVerificationReport extends VerificationReport {
  directory: string;
  bagInfo: Record<string, string> | null;
}

export interface DirectoryCheckResult {
  directory: string;
  hygiene: HygieneAuditReport;
  sessionInfoPreview: string;
}

export interface DirectorySealResult {
  directory: string;
  filesWritten: string[];
  payloadCount: number;
  payloadOctets: number;
  payloadOxum: string;
  hygiene: HygieneAuditReport;
  entries: HashedFileEntry[];
  bagFiles: CreatedBagFiles;
}

export declare const LOSSLESS_AUDIO_EXTS: Set<string>;
export declare const LOSSY_AUDIO_EXTS: Set<string>;
export declare const DAW_PROJECT_EXTS: Set<string>;
export declare const BAGIT_VERSION: string;
export declare const BAGIT_ENCODING: string;
export declare const BAG_SOFTWARE_AGENT: string;
export declare const BAGIT_TAG_FILES: Set<string>;

export declare function parseWavHeader(input: Uint8Array | ArrayBuffer, totalFileSize?: number): AudioHeaderInfo;
export declare function parseAiffHeader(input: Uint8Array | ArrayBuffer): AudioHeaderInfo;
export declare function parseAudioHeader(input: Uint8Array | ArrayBuffer, totalFileSize?: number): AudioHeaderInfo | null;
export declare function buildSyntheticWav(options?: SyntheticWavOptions): Uint8Array;

export declare function sha256Hex(input: Uint8Array | ArrayBuffer | string): Promise<string>;
export declare function sha256FallbackHex(message: Uint8Array): string;

export declare function normalizePath(relPath: string): string;
export declare function isJunkPath(relPath: string): boolean;
export declare function isReferenceMixCandidate(entry: SessionFileEntry): boolean;
export declare function formatBytes(bytes: number): string;
export declare function formatDuration(seconds: number): string;
export declare function auditSessionHygiene(files: SessionFileEntry[]): HygieneAuditReport;
export declare function generateSessionInfoMarkdown(
  metadata?: BagMetadata,
  hygieneReport?: HygieneAuditReport | null,
  bagSummary?: { payloadOctets: number; payloadCount: number } | null
): string;

export declare function isBagTagFile(relPath: string): boolean;
export declare function encodeBagPath(relPath: string): string;
export declare function decodeBagPath(encoded: string): string;
export declare function formatBagitTxt(): string;
export declare function formatBagInfoTxt(meta?: BagMetadata): string;
export declare function parseBagInfoTxt(text: string): Record<string, string>;
export declare function toManifestPayloadPath(relPath: string): string;
export declare function formatManifestSha256(entries: Array<{ relPath: string; sha256: string }>): string;
export declare function parseManifestSha256(text: string): ParsedManifest;
export declare function createBagFiles(params: {
  entries: Array<{ relPath: string; size: number; sha256: string }>;
  metadata?: BagMetadata;
  hygieneReport?: HygieneAuditReport | null;
}): CreatedBagFiles;
export declare function verifyBagEntries(params: {
  manifestText: string;
  actualEntries: Array<{ relPath: string; size?: number; sha256: string }>;
  allowUntracked?: boolean;
}): VerificationReport;

export declare function hashFileNode(filePath: string): Promise<string>;
export declare function readFileHead(filePath: string, maxBytes?: number): Promise<Uint8Array>;
export declare function walkDirectory(rootDir: string): Promise<Array<{ absPath: string; relPath: string; size: number }>>;
export declare function checkDirectory(
  dirPath: string,
  options?: { metadata?: BagMetadata }
): Promise<DirectoryCheckResult>;
export declare function sealDirectory(
  dirPath: string,
  options?: {
    metadata?: BagMetadata;
    dryRun?: boolean;
    onProgress?: (progress: { current: number; total: number; relPath: string }) => void;
  }
): Promise<DirectorySealResult>;
export declare function verifyDirectory(
  dirPath: string,
  options?: {
    allowUntracked?: boolean;
    onProgress?: (progress: { current: number; total: number; relPath: string }) => void;
  }
): Promise<DirectoryVerificationReport>;
