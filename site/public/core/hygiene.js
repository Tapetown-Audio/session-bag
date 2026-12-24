/**
 * Recording Academy P&E Wing / NARAS-aligned DAW session archive hygiene auditor
 * and SESSION_INFO.md generator.
 * Zero dependencies; runs identically in Node.js and modern browsers.
 */

export const LOSSLESS_AUDIO_EXTS = new Set([".wav", ".bwf", ".aif", ".aiff", ".flac"]);
export const LOSSY_AUDIO_EXTS = new Set([".mp3", ".aac", ".m4a", ".ogg", ".opus", ".wma"]);
export const DAW_PROJECT_EXTS = new Set([
  ".ptx",
  ".ptf",
  ".pts",
  ".logicx",
  ".als",
  ".rpp",
  ".cpr",
  ".npr",
  ".song",
  ".flp",
  ".ardour",
  ".sesx",
  ".band",
]);

const REF_MIX_PATTERN = /(^|[\s._/-])(final|master|ref|reference|rough|mix|2mix|2-mix|stereo[\s._-]?mix|bounce|print|full[\s._-]?mix|mixdown|main[\s._-]?mix)([\s._/-]|$)/i;

const JUNK_BASENAME_SET = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  "wavecache.wfm",
  "icon\r",
]);

const JUNK_EXT_SET = new Set([".reapeaks", ".peak", ".pkf", ".asd", ".ovw", ".tmp", ".bak"]);

const JUNK_DIR_PATTERNS = [
  /(^|\/)fade files(\/|$)/i,
  /(^|\/)session file backups(\/|$)/i,
  /(^|\/)autobackup(\/|$)/i,
  /(^|\/)backups?(\/|$)/i,
  /(^|\/)undo history(\/|$)/i,
  /(^|\/)__macosx(\/|$)/i,
  /(^|\/)\.trash(\/|$)/i,
  /(^|\/)wavecache(\/|$)/i,
];

const FORBIDDEN_WIN_CHARS = /[<>:"|?*]/;
const CONTROL_CHARS = /[\x00-\x1f]/;
const NON_ASCII_CHARS = /[^\x20-\x7e]/;

export function normalizePath(relPath) {
  return String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "");
}

function getExt(relPath) {
  const base = relPath.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot).toLowerCase();
}

function getBaseName(relPath) {
  return relPath.split("/").pop() || "";
}

export function isJunkPath(relPath) {
  const norm = normalizePath(relPath);
  const base = getBaseName(norm);
  const baseLower = base.toLowerCase();
  if (JUNK_BASENAME_SET.has(baseLower)) return true;
  if (base.startsWith("._")) return true;
  const ext = getExt(norm);
  if (JUNK_EXT_SET.has(ext)) return true;
  for (const rx of JUNK_DIR_PATTERNS) {
    if (rx.test(norm)) return true;
  }
  return false;
}

export function isReferenceMixCandidate(entry) {
  const norm = normalizePath(entry.relPath);
  const ext = getExt(norm);
  if (!LOSSLESS_AUDIO_EXTS.has(ext) && !LOSSY_AUDIO_EXTS.has(ext)) return false;
  if (REF_MIX_PATTERN.test(norm)) return true;
  // Also recognize a stereo file sitting directly in a Mix / Master / Ref folder
  const dirPart = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : "";
  if (/(^|\/)(mix|mixes|master|masters|ref|reference|bounces)(\/|$)/i.test(dirPart)) {
    if (!entry.wavInfo || entry.wavInfo.channels === 2) return true;
  }
  return false;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(v >= 100 ? 1 : 2)} ${units[u]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "unknown";
  const totalSec = Math.round(seconds);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Audit a session folder's file inventory against Recording Academy P&E Wing / NARAS
 * archival readiness guidelines.
 *
 * @param {Array<{ relPath: string, size: number, wavInfo?: object | null }>} files
 * @returns {object} Hygiene audit report
 */
export function auditSessionHygiene(files) {
  const entries = (files || []).map((f) => ({
    relPath: normalizePath(f.relPath),
    size: Number(f.size) || 0,
    wavInfo: f.wavInfo || null,
  }));

  const losslessFiles = [];
  const lossyFiles = [];
  const dawProjectFiles = [];
  const junkFiles = [];
  const referenceMixes = [];
  const stemCandidates = [];

  const forbiddenCharPaths = [];
  const nonAsciiPaths = [];
  const longPaths = [];
  const trailingSpaceDotPaths = [];

  let totalBytes = 0;

  for (const entry of entries) {
    totalBytes += entry.size;
    const ext = getExt(entry.relPath);
    const junk = isJunkPath(entry.relPath);

    if (junk) {
      junkFiles.push(entry.relPath);
    }

    if (LOSSLESS_AUDIO_EXTS.has(ext) && !junk) {
      losslessFiles.push(entry);
    } else if (LOSSY_AUDIO_EXTS.has(ext) && !junk) {
      lossyFiles.push(entry);
    } else if (DAW_PROJECT_EXTS.has(ext) && !junk) {
      dawProjectFiles.push(entry);
    }

    if (!junk && isReferenceMixCandidate(entry)) {
      referenceMixes.push(entry);
    }

    // Path portability checks (skip OS junk files like Icon\r when flagging portability)
    if (!junk) {
      const segments = entry.relPath.split("/");
      if (FORBIDDEN_WIN_CHARS.test(entry.relPath) || CONTROL_CHARS.test(entry.relPath)) {
        forbiddenCharPaths.push(entry.relPath);
      }
      if (NON_ASCII_CHARS.test(entry.relPath)) {
        nonAsciiPaths.push(entry.relPath);
      }
      if (entry.relPath.length > 180) {
        longPaths.push(entry.relPath);
      }
      if (segments.some((seg) => seg.endsWith(" ") || seg.endsWith(".") || seg.startsWith(" "))) {
        trailingSpaceDotPaths.push(entry.relPath);
      }
    }
  }

  const refPathSet = new Set(referenceMixes.map((r) => r.relPath));
  for (const f of losslessFiles) {
    if (!refPathSet.has(f.relPath)) {
      stemCandidates.push(f);
    }
  }

  // Audio header summary
  const sampleRateSet = new Set();
  const bitDepthSet = new Set();
  const formatSet = new Set();
  const channelSet = new Set();
  const invalidWavPaths = [];
  let maxDurationSec = 0;

  for (const f of losslessFiles) {
    if (f.wavInfo) {
      if (f.wavInfo.valid) {
        sampleRateSet.add(f.wavInfo.sampleRate);
        bitDepthSet.add(f.wavInfo.isFloat ? `${f.wavInfo.bitDepth}-bit float` : `${f.wavInfo.bitDepth}-bit`);
        formatSet.add(f.wavInfo.format);
        channelSet.add(f.wavInfo.channels);
        if (typeof f.wavInfo.durationSec === "number" && f.wavInfo.durationSec > maxDurationSec) {
          maxDurationSec = f.wavInfo.durationSec;
        }
      } else {
        invalidWavPaths.push(`${f.relPath} (${f.wavInfo.error || "invalid header"})`);
      }
    }
  }

  const checks = [];

  // 1. Consolidated lossless stems / multitracks
  if (entries.length === 0) {
    checks.push({
      id: "stems_present",
      title: "Consolidated Audio Stems / Multitracks",
      status: "FAIL",
      detail: "No files found in session folder.",
      items: [],
    });
  } else if (dawProjectFiles.length > 0 && losslessFiles.length === 0) {
    checks.push({
      id: "stems_present",
      title: "Consolidated Audio Stems / Multitracks",
      status: "FAIL",
      detail:
        "DAW project files found with zero lossless WAV/AIFF/FLAC audio. Print zero-start consolidated stems before archiving so the song survives discontinued DAWs and plugins.",
      items: dawProjectFiles.map((f) => f.relPath),
    });
  } else if (stemCandidates.length === 0 && losslessFiles.length <= 1) {
    checks.push({
      id: "stems_present",
      title: "Consolidated Audio Stems / Multitracks",
      status: "WARN",
      detail:
        losslessFiles.length === 1
          ? "Only 1 lossless audio file found. NARAS P&E Wing guidelines recommend archiving consolidated zero-start multitracks or stems alongside the stereo mix."
          : "No lossless multitracks or stems detected.",
      items: losslessFiles.map((f) => f.relPath),
    });
  } else {
    checks.push({
      id: "stems_present",
      title: "Consolidated Audio Stems / Multitracks",
      status: "PASS",
      detail: `${stemCandidates.length || losslessFiles.length} lossless audio stem/track files detected (${losslessFiles.length} total lossless audio files).`,
      items: [],
    });
  }

  // 2. Final / rough stereo reference mix
  if (referenceMixes.length > 0) {
    checks.push({
      id: "reference_mix",
      title: "Stereo Reference / Final Mix",
      status: "PASS",
      detail: `Reference mix found: ${referenceMixes.slice(0, 3).map((r) => r.relPath).join(", ")}${referenceMixes.length > 3 ? ` (+${referenceMixes.length - 3} more)` : ""}.`,
      items: referenceMixes.map((r) => r.relPath),
    });
  } else {
    checks.push({
      id: "reference_mix",
      title: "Stereo Reference / Final Mix",
      status: "WARN",
      detail:
        "No obvious final or rough stereo reference mix found (e.g., Song_FinalMix.wav or RoughMix.wav). Include a printed stereo reference so future engineers can hear the intended balance.",
      items: [],
    });
  }

  // 3. Lossless audio format check
  if (losslessFiles.length === 0 && lossyFiles.length > 0) {
    checks.push({
      id: "lossless_audio",
      title: "Lossless Audio Format (WAV / AIFF)",
      status: "FAIL",
      detail: `Archive contains only lossy audio (${lossyFiles.length} file${lossyFiles.length === 1 ? "" : "s"}: MP3/AAC/M4A/OGG). Archive uncompressed 24-bit WAV or AIFF files instead.`,
      items: lossyFiles.map((f) => f.relPath),
    });
  } else if (invalidWavPaths.length > 0) {
    checks.push({
      id: "lossless_audio",
      title: "Lossless Audio Format (WAV / AIFF)",
      status: "FAIL",
      detail: `${invalidWavPaths.length} WAV/AIFF file(s) failed header parsing and may already be truncated or corrupted.`,
      items: invalidWavPaths,
    });
  } else if (lossyFiles.length > 0) {
    checks.push({
      id: "lossless_audio",
      title: "Lossless Audio Format (WAV / AIFF)",
      status: "WARN",
      detail: `Lossless audio present (${losslessFiles.length} files), alongside ${lossyFiles.length} lossy file(s). Keep lossy files only as listening copies, never as master stems.`,
      items: lossyFiles.map((f) => f.relPath),
    });
  } else if (losslessFiles.length > 0) {
    const only16Bit = bitDepthSet.size === 1 && bitDepthSet.has("16-bit");
    if (only16Bit) {
      checks.push({
        id: "lossless_audio",
        title: "Lossless Audio Format (WAV / AIFF)",
        status: "WARN",
        detail: "All parsed WAV/AIFF files are 16-bit. 24-bit PCM or 32-bit float is recommended for multitrack archives.",
        items: [],
      });
    } else {
      checks.push({
        id: "lossless_audio",
        title: "Lossless Audio Format (WAV / AIFF)",
        status: "PASS",
        detail: `All ${losslessFiles.length} audio files are uncompressed lossless (${[...formatSet].join(", ") || "WAV/AIFF/FLAC"}).`,
        items: [],
      });
    }
  } else {
    checks.push({
      id: "lossless_audio",
      title: "Lossless Audio Format (WAV / AIFF)",
      status: "WARN",
      detail: "No audio files detected in this folder.",
      items: [],
    });
  }

  // 4. Sample rate consistency & zero-start stem length parity
  const parsedStems = stemCandidates.filter((f) => f.wavInfo && f.wavInfo.valid);
  const stemSampleRates = new Set(parsedStems.map((f) => f.wavInfo.sampleRate));
  const stemDurations = parsedStems
    .map((f) => ({ relPath: f.relPath, durationSec: f.wavInfo.durationSec }))
    .filter((d) => typeof d.durationSec === "number" && d.durationSec > 0);

  let lengthOutliers = [];
  if (stemDurations.length >= 2) {
    const sorted = [...stemDurations].sort((a, b) => a.durationSec - b.durationSec);
    const median = sorted[Math.floor(sorted.length / 2)].durationSec;
    if (median > 0) {
      lengthOutliers = stemDurations.filter((d) => Math.abs(d.durationSec - median) / median > 0.05);
    }
  }

  if (stemSampleRates.size > 1) {
    checks.push({
      id: "audio_consistency",
      title: "Sample Rate & Zero-Start Length Parity",
      status: "WARN",
      detail: `Mixed sample rates across stems (${[...stemSampleRates].sort((a, b) => a - b).join(", ")} Hz). Consolidate all multitracks to one sample rate before archiving.`,
      items: parsedStems.map((f) => `${f.relPath} (${f.wavInfo.sampleRate} Hz, ${f.wavInfo.bitDepth}-bit)`),
    });
  } else if (lengthOutliers.length > 0) {
    checks.push({
      id: "audio_consistency",
      title: "Sample Rate & Zero-Start Length Parity",
      status: "WARN",
      detail: `${lengthOutliers.length} stem(s) differ in duration by more than 5% from the median length. Consolidate all stems from bar 1 (00:00:00) so they align automatically in any DAW.`,
      items: lengthOutliers.map((o) => `${o.relPath} (${formatDuration(o.durationSec)})`),
    });
  } else if (sampleRateSet.size > 0) {
    const srText = [...sampleRateSet].map((sr) => `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`).join(", ");
    const bdText = [...bitDepthSet].join(", ");
    checks.push({
      id: "audio_consistency",
      title: "Sample Rate & Zero-Start Length Parity",
      status: "PASS",
      detail: `Consistent audio specs (${srText}, ${bdText})${stemDurations.length >= 2 ? " with aligned stem lengths" : ""}.`,
      items: [],
    });
  } else {
    checks.push({
      id: "audio_consistency",
      title: "Sample Rate & Zero-Start Length Parity",
      status: "PASS",
      detail: "No conflicting WAV/AIFF headers detected.",
      items: [],
    });
  }

  // 5. DAW cache, backup & OS junk files
  if (junkFiles.length > 0) {
    checks.push({
      id: "junk_files",
      title: "DAW Cache & OS Junk Files",
      status: "WARN",
      detail: `Found ${junkFiles.length} cache, backup, or OS junk file(s) (.DS_Store, WaveCache.wfm, .reapeaks, Fade Files, Backup). Remove ephemeral caches before long-term sealing to keep manifests clean.`,
      items: junkFiles,
    });
  } else {
    checks.push({
      id: "junk_files",
      title: "DAW Cache & OS Junk Files",
      status: "PASS",
      detail: "No .DS_Store, WaveCache, .reapeaks, Fade Files, or backup clutter detected.",
      items: [],
    });
  }

  // 6. Cross-platform path portability
  const portabilityIssues = [
    ...forbiddenCharPaths.map((p) => `Forbidden Windows char (<>:"|?*): ${p}`),
    ...trailingSpaceDotPaths.map((p) => `Starting/trailing space or dot: ${p}`),
    ...longPaths.map((p) => `Long path (${p.length} chars > 180): ${p}`),
    ...nonAsciiPaths.map((p) => `Non-ASCII filename (macOS/Windows Unicode mismatch risk): ${p}`),
  ];

  if (forbiddenCharPaths.length > 0 || trailingSpaceDotPaths.length > 0) {
    checks.push({
      id: "path_portability",
      title: "Cross-Platform Filename Portability",
      status: "FAIL",
      detail: `${forbiddenCharPaths.length + trailingSpaceDotPaths.length} file(s) use characters forbidden on Windows or exFAT drives (< > : " | ? * or trailing dots/spaces). Rename before copying across OSes.`,
      items: portabilityIssues,
    });
  } else if (longPaths.length > 0 || nonAsciiPaths.length > 0) {
    checks.push({
      id: "path_portability",
      title: "Cross-Platform Filename Portability",
      status: "WARN",
      detail: `${portabilityIssues.length} path portability warning(s) (non-ASCII characters or paths over 180 characters). Plain ASCII filenames travel cleanly between macOS, Windows, Linux, and cloud storage.`,
      items: portabilityIssues,
    });
  } else {
    checks.push({
      id: "path_portability",
      title: "Cross-Platform Filename Portability",
      status: "PASS",
      detail: "All file paths are clean ASCII under 180 characters with zero forbidden Windows/exFAT characters.",
      items: [],
    });
  }

  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const c of checks) {
    if (c.status === "PASS") pass++;
    else if (c.status === "WARN") warn++;
    else if (c.status === "FAIL") fail++;
  }

  const status = fail > 0 ? "FAIL" : warn > 0 ? "WARN" : "PASS";

  return {
    status,
    checks,
    counts: {
      pass,
      warn,
      fail,
      totalFiles: entries.length,
      totalBytes,
      losslessCount: losslessFiles.length,
      lossyCount: lossyFiles.length,
      dawProjectCount: dawProjectFiles.length,
      referenceMixCount: referenceMixes.length,
      stemCount: stemCandidates.length,
      junkCount: junkFiles.length,
    },
    audioSummary: {
      sampleRates: [...sampleRateSet].sort((a, b) => a - b),
      bitDepths: [...bitDepthSet].sort(),
      formats: [...formatSet].sort(),
      channels: [...channelSet].sort((a, b) => a - b),
      maxDurationSec: maxDurationSec > 0 ? maxDurationSec : null,
      referenceMixes: referenceMixes.map((r) => r.relPath),
    },
    files: entries,
  };
}

/**
 * Generate a crisp, human-readable NARAS P&E Wing-aligned SESSION_INFO.md manifest.
 *
 * @param {object} metadata
 * @param {object} hygieneReport
 * @param {object} [bagSummary]
 * @returns {string}
 */
export function generateSessionInfoMarkdown(metadata = {}, hygieneReport = null, bagSummary = null) {
  const dateStr = (metadata.date || new Date().toISOString().slice(0, 10)).trim();
  const artist = (metadata.artist || "").trim() || "(Not specified)";
  const project = (metadata.project || "").trim() || "(Not specified)";
  const engineer = (metadata.engineer || "").trim() || "(Not specified)";
  const studio = (metadata.studio || "").trim() || "(Not specified)";
  const bpm = (metadata.bpm || "").trim() || "(Not specified)";
  const externalId = (metadata.externalIdentifier || "").trim();
  const notes = (metadata.notes || "").trim();

  const audio = hygieneReport?.audioSummary || {};
  const counts = hygieneReport?.counts || {};

  const srSummary =
    audio.sampleRates && audio.sampleRates.length > 0
      ? audio.sampleRates.map((sr) => `${sr} Hz`).join(", ")
      : "(Not detected)";
  const bdSummary =
    audio.bitDepths && audio.bitDepths.length > 0 ? audio.bitDepths.join(", ") : "(Not detected)";
  const fmtSummary =
    audio.formats && audio.formats.length > 0 ? audio.formats.join(", ") : "(Not detected)";
  const durSummary =
    typeof audio.maxDurationSec === "number" ? formatDuration(audio.maxDurationSec) : "(Not detected)";

  const lines = [];
  lines.push("# SESSION INFO");
  lines.push("");
  lines.push("Generated by `@tapetown-audio/session-bag` (RFC 8493 BagIt SHA-256 + Recording Academy P&E Wing archival hygiene).");
  lines.push("");
  lines.push("## Project Credits");
  lines.push("");
  lines.push(`- **Artist:** ${artist}`);
  lines.push(`- **Album / Song / Project:** ${project}`);
  lines.push(`- **Archive Date:** ${dateStr}`);
  lines.push(`- **BPM / Tempo:** ${bpm}`);
  lines.push(`- **Engineer:** ${engineer}`);
  lines.push(`- **Studio:** ${studio}`);
  if (externalId) {
    lines.push(`- **Catalog / External ID:** ${externalId}`);
  }
  lines.push("");
  lines.push("## Audio Technical Summary");
  lines.push("");
  lines.push(`- **Formats:** ${fmtSummary}`);
  lines.push(`- **Sample Rate(s):** ${srSummary}`);
  lines.push(`- **Bit Depth(s):** ${bdSummary}`);
  lines.push(`- **Longest Track Duration:** ${durSummary}`);
  lines.push(`- **Lossless Audio Files:** ${counts.losslessCount ?? 0}`);
  lines.push(`- **Total Archived Files:** ${bagSummary?.payloadCount ?? counts.totalFiles ?? 0}`);
  lines.push(`- **Total Payload Size:** ${formatBytes(bagSummary?.payloadOctets ?? counts.totalBytes ?? 0)}`);
  if (audio.referenceMixes && audio.referenceMixes.length > 0) {
    lines.push(`- **Reference Mix(es):** ${audio.referenceMixes.join(", ")}`);
  }
  lines.push("");

  if (bagSummary) {
    lines.push("## Integrity & Verification (RFC 8493 BagIt)");
    lines.push("");
    lines.push("- **Checksum Algorithm:** SHA-256 (`manifest-sha256.txt`)");
    lines.push(`- **Payload-Oxum:** \`${bagSummary.payloadOctets}.${bagSummary.payloadCount}\``);
    lines.push("- **CLI Verification:** clone https://github.com/Tapetown-Audio/session-bag and run `node session-bag/packages/core/bin/session-bag.mjs verify <this folder>` (Node.js 18+).");
    lines.push("- **Browser Verification:** Drop this folder into https://archive.tapetownstudio.com/ (100% local, zero uploads).");
    lines.push("");
  }

  if (hygieneReport && Array.isArray(hygieneReport.checks)) {
    lines.push(`## Archival Hygiene Audit (${hygieneReport.status})`);
    lines.push("");
    for (const c of hygieneReport.checks) {
      lines.push(`- **[${c.status}] ${c.title}:** ${c.detail}`);
    }
    lines.push("");
  }

  if (notes) {
    lines.push("## Session Notes");
    lines.push("");
    lines.push(notes);
    lines.push("");
  }

  if (hygieneReport && Array.isArray(hygieneReport.files) && hygieneReport.files.length > 0) {
    lines.push("## File Inventory");
    lines.push("");
    const sorted = [...hygieneReport.files].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    for (const f of sorted) {
      let meta = formatBytes(f.size);
      if (f.wavInfo && f.wavInfo.valid) {
        const ch = f.wavInfo.channels === 1 ? "mono" : f.wavInfo.channels === 2 ? "stereo" : `${f.wavInfo.channels}ch`;
        const bd = f.wavInfo.isFloat ? `${f.wavInfo.bitDepth}-bit float` : `${f.wavInfo.bitDepth}-bit`;
        const dur = typeof f.wavInfo.durationSec === "number" ? `, ${formatDuration(f.wavInfo.durationSec)}` : "";
        meta = `${meta} (${f.wavInfo.format}, ${f.wavInfo.sampleRate} Hz, ${bd}, ${ch}${dur})`;
      }
      lines.push(`- \`${f.relPath}\` - ${meta}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
