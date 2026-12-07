import {
  parseAudioHeader,
  buildSyntheticWav,
  sha256Hex,
  normalizePath,
  formatBytes,
  formatDuration,
  auditSessionHygiene,
  isBagTagFile,
  parseBagInfoTxt,
  createBagFiles,
  verifyBagEntries,
} from "./core/index.js";

const HEADER_READ_BYTES = 65536;

// --- DOM helpers ---
const $ = (id) => document.getElementById(id);

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getExtLower(relPath) {
  const base = relPath.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Yield back to browser paint loop so progress bars update smoothly during hashing.
 */
function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Trigger a browser text file download cleanly without leaving dangling object URLs.
 */
function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Strip a single common top-level directory prefix from dropped/selected files
 * (e.g. `MySong_Session/Stems/01_Kick.wav` -> `Stems/01_Kick.wav`).
 * Returns `{ rootName, items }`.
 */
function stripCommonRoot(rawItems) {
  const cleaned = rawItems
    .map((item) => ({
      ...item,
      relPath: normalizePath(item.relPath),
    }))
    .filter((item) => item.relPath && !item.relPath.split("/").includes(".git"));

  if (cleaned.length === 0) {
    return { rootName: "session-folder", items: [] };
  }

  const firstSegs = new Set();
  let allNested = true;
  for (const item of cleaned) {
    const idx = item.relPath.indexOf("/");
    if (idx === -1) {
      allNested = false;
      break;
    }
    firstSegs.add(item.relPath.slice(0, idx));
  }

  if (allNested && firstSegs.size === 1) {
    const [rootName] = firstSegs;
    const prefix = `${rootName}/`;
    return {
      rootName,
      items: cleaned.map((item) => ({
        ...item,
        relPath: item.relPath.slice(prefix.length),
      })),
    };
  }

  return { rootName: "selected-files", items: cleaned };
}

/**
 * Recursively traverse a FileSystemEntry (from drag-and-drop DataTransferItem.webkitGetAsEntry).
 */
function readAllDirEntries(dirReader) {
  return new Promise((resolve, reject) => {
    const all = [];
    function readBatch() {
      dirReader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(all);
          } else {
            all.push(...batch);
            readBatch();
          }
        },
        (err) => reject(err)
      );
    }
    readBatch();
  });
}

async function traverseEntry(entry, prefix = "") {
  if (!entry) return [];
  if (entry.name === ".git") return [];

  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    return [{ relPath, size: file.size, file }];
  }

  if (entry.isDirectory) {
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const reader = entry.createReader();
    const children = await readAllDirEntries(reader);
    const out = [];
    for (const child of children) {
      const nested = await traverseEntry(child, nextPrefix);
      out.push(...nested);
    }
    return out;
  }

  return [];
}

async function extractDroppedItems(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  const entries = [];
  for (const item of items) {
    if (typeof item.webkitGetAsEntry === "function") {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const collected = [];
    for (const entry of entries) {
      const found = await traverseEntry(entry, "");
      collected.push(...found);
    }
    return stripCommonRoot(collected);
  }

  const files = Array.from(dataTransfer.files || []).map((file) => ({
    relPath: file.webkitRelativePath || file.name,
    size: file.size,
    file,
  }));
  return stripCommonRoot(files);
}

function extractInputFiles(fileList) {
  const files = Array.from(fileList || []).map((file) => ({
    relPath: file.webkitRelativePath || file.name,
    size: file.size,
    file,
  }));
  return stripCommonRoot(files);
}

/**
 * Read bytes from either a browser File or an in-memory Uint8Array item.
 */
async function readItemHead(item, maxBytes = HEADER_READ_BYTES) {
  if (item.bytes instanceof Uint8Array) {
    return item.bytes.subarray(0, Math.min(item.bytes.byteLength, maxBytes));
  }
  const slice = item.file.slice(0, Math.min(item.file.size, maxBytes));
  return new Uint8Array(await slice.arrayBuffer());
}

async function readItemBytes(item) {
  if (item.bytes instanceof Uint8Array) {
    return item.bytes;
  }
  const buf = await item.file.arrayBuffer();
  return new Uint8Array(buf);
}

async function readItemText(item) {
  if (typeof item.text === "string") return item.text;
  if (item.bytes instanceof Uint8Array) {
    return new TextDecoder("utf-8").decode(item.bytes);
  }
  return item.file.text();
}

// --- Application State ---
const state = {
  mode: "seal",
  seal: {
    folderName: "",
    entries: [],
    hygiene: null,
    bagFiles: null,
    activePreview: "manifest-sha256.txt",
    elapsedMs: 0,
  },
  verify: {
    folderName: "",
    manifestText: "",
    bagInfo: null,
    actualEntries: [],
    report: null,
    demoNote: "",
    elapsedMs: 0,
  },
};

// --- Metadata helpers ---
function readMetadataForm() {
  return {
    artist: $("meta-artist").value.trim(),
    project: $("meta-project").value.trim(),
    engineer: $("meta-engineer").value.trim(),
    studio: $("meta-studio").value.trim(),
    sourceOrganization: $("meta-studio").value.trim(),
    bpm: $("meta-bpm").value.trim(),
    externalIdentifier: $("meta-id").value.trim(),
    date: $("meta-date").value.trim() || todayIsoDate(),
    baggingDate: $("meta-date").value.trim() || todayIsoDate(),
    notes: $("meta-notes").value.trim(),
  };
}

function setMetadataForm(meta) {
  $("meta-artist").value = meta.artist || "";
  $("meta-project").value = meta.project || "";
  $("meta-engineer").value = meta.engineer || "";
  $("meta-studio").value = meta.studio || "";
  $("meta-bpm").value = meta.bpm || "";
  $("meta-id").value = meta.externalIdentifier || "";
  $("meta-date").value = meta.date || todayIsoDate();
  $("meta-notes").value = meta.notes || "";
}

// --- Mode switching ---
function switchMode(mode) {
  state.mode = mode;
  $("tab-seal").setAttribute("aria-pressed", String(mode === "seal"));
  $("tab-verify").setAttribute("aria-pressed", String(mode === "verify"));
  $("panel-seal").hidden = mode !== "seal";
  $("panel-verify").hidden = mode !== "verify";
}

// --- Progress helpers ---
function showProgress(prefix, current, total, labelText) {
  const wrap = $(`${prefix}-progress`);
  const label = $(`${prefix}-progress-label`);
  const pctEl = $(`${prefix}-progress-pct`);
  const fill = $(`${prefix}-progress-fill`);
  const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
  wrap.hidden = false;
  label.textContent = labelText;
  pctEl.textContent = `${pct}%`;
  fill.style.width = `${pct}%`;
}

function hideProgress(prefix) {
  $(`${prefix}-progress`).hidden = true;
}

function showError(prefix, msg) {
  const box = $(`${prefix}-error`);
  $(`${prefix}-error-text`).textContent = msg;
  box.hidden = false;
}

function clearError(prefix) {
  $(`${prefix}-error`).hidden = true;
  $(`${prefix}-error-text`).textContent = "";
}

// --- TAB 1: SEAL & AUDIT ---
function rebuildSealOutputs() {
  if (!state.seal.hygiene || state.seal.entries.length === 0) return;
  const metadata = readMetadataForm();
  state.seal.bagFiles = createBagFiles({
    entries: state.seal.entries,
    metadata,
    hygieneReport: state.seal.hygiene,
  });
  renderSealPreview();
}

function getSealFileContent(name) {
  const bf = state.seal.bagFiles;
  if (!bf) return "";
  if (name === "manifest-sha256.txt") return bf.manifestSha256Txt;
  if (name === "bagit.txt") return bf.bagitTxt;
  if (name === "bag-info.txt") return bf.bagInfoTxt;
  if (name === "SESSION_INFO.md") return bf.sessionInfoMd;
  return "";
}

function renderSealPreview() {
  const name = state.seal.activePreview;
  document.querySelectorAll("[data-preview]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.preview === name));
  });
  $("seal-preview-box").textContent = getSealFileContent(name);
}

function renderSealResults() {
  const { hygiene, bagFiles, elapsedMs, folderName } = state.seal;
  if (!hygiene || !bagFiles) return;

  $("seal-results").hidden = false;
  $("seal-clear-btn").disabled = false;

  const drop = $("seal-drop");
  drop.classList.add("is-loaded");
  $("seal-drop-state").textContent = "sealed";
  $("seal-drop-title").textContent = folderName;
  $("seal-drop-meta").textContent = `${bagFiles.payloadCount} payload file${bagFiles.payloadCount === 1 ? "" : "s"} hashed (${formatBytes(bagFiles.payloadOctets)}) in ${(elapsedMs / 1000).toFixed(2)} s.`;

  const badge = $("seal-hygiene-badge");
  badge.textContent = `HYGIENE: ${hygiene.status}`;
  badge.className = `badge ${
    hygiene.status === "PASS" ? "badge-pass" : hygiene.status === "WARN" ? "badge-warn" : "badge-fail"
  }`;

  $("seal-file-count").textContent = `${bagFiles.payloadCount} file${bagFiles.payloadCount === 1 ? "" : "s"}`;
  $("seal-total-size").textContent = formatBytes(bagFiles.payloadOctets);
  $("seal-oxum").textContent = `Payload-Oxum: ${bagFiles.payloadOxum}`;

  const audio = hygiene.audioSummary;
  const srText = audio.sampleRates.length > 0
    ? audio.sampleRates.map((sr) => `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`).join(", ")
    : "No WAV/AIFF headers";
  const bdText = audio.bitDepths.length > 0 ? audio.bitDepths.join(", ") : "";
  const fmtText = audio.formats.length > 0 ? audio.formats.join(", ") : "";
  $("seal-audio-specs").textContent = [fmtText, srText, bdText].filter(Boolean).join(" / ");
  $("seal-audio-dur").textContent =
    typeof audio.maxDurationSec === "number" ? `longest: ${formatDuration(audio.maxDurationSec)}` : "";

  const c = hygiene.counts;
  $("seal-inventory-counts").textContent =
    `${c.losslessCount} lossless, ${c.referenceMixCount} ref mix, ${c.lossyCount} lossy, ${c.dawProjectCount} DAW project, ${c.junkCount} junk`;

  $("seal-elapsed").textContent = `computed locally in ${(elapsedMs / 1000).toFixed(2)} s`;
  $("seal-checks-summary").textContent = `${c.pass} pass / ${c.warn} warn / ${c.fail} fail`;

  const listEl = $("seal-hygiene-list");
  listEl.innerHTML = hygiene.checks
    .map((check) => {
      const badgeCls =
        check.status === "PASS" ? "badge-pass" : check.status === "WARN" ? "badge-warn" : "badge-fail";
      let pathsHtml = "";
      if (check.items && check.items.length > 0 && check.status !== "PASS") {
        const shown = check.items.slice(0, 25);
        const more = check.items.length - shown.length;
        pathsHtml = `<ul class="hygiene-paths">${shown
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join("")}${more > 0 ? `<li>(+${more} more)</li>` : ""}</ul>`;
      }
      return `
        <div class="hygiene-item">
          <div class="hygiene-head">
            <span class="hygiene-title">${escapeHtml(check.title)}</span>
            <span class="badge ${badgeCls}">${escapeHtml(check.status)}</span>
          </div>
          <div class="hygiene-detail">${escapeHtml(check.detail)}</div>
          ${pathsHtml}
        </div>
      `;
    })
    .join("");

  renderSealPreview();
}

async function runSealPipeline(folderName, rawItems) {
  clearError("seal");
  $("seal-results").hidden = true;

  const payloadItems = rawItems
    .filter((item) => !isBagTagFile(item.relPath))
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  if (payloadItems.length === 0) {
    showError("seal", "No payload files found in the selected folder.");
    return;
  }

  const startedAt = performance.now();
  const hashedEntries = [];

  try {
    for (let i = 0; i < payloadItems.length; i++) {
      const item = payloadItems[i];
      showProgress(
        "seal",
        i,
        payloadItems.length,
        `Hashing ${i + 1} / ${payloadItems.length}: ${item.relPath} (${formatBytes(item.size)})`
      );
      await nextFrame();

      let wavInfo = null;
      const ext = getExtLower(item.relPath);
      if (ext === ".wav" || ext === ".bwf" || ext === ".aif" || ext === ".aiff") {
        try {
          const head = await readItemHead(item, HEADER_READ_BYTES);
          wavInfo = parseAudioHeader(head, item.size);
        } catch (err) {
          wavInfo = { valid: false, format: ext.toUpperCase().slice(1), error: err.message };
        }
      }

      const bytes = await readItemBytes(item);
      const sha256 = await sha256Hex(bytes);

      hashedEntries.push({
        relPath: item.relPath,
        size: item.size,
        sha256,
        wavInfo,
      });
    }

    showProgress("seal", payloadItems.length, payloadItems.length, "Building RFC 8493 manifests...");
    await nextFrame();

    const hygiene = auditSessionHygiene(hashedEntries);
    const metadata = readMetadataForm();
    const bagFiles = createBagFiles({
      entries: hashedEntries,
      metadata,
      hygieneReport: hygiene,
    });

    state.seal.folderName = folderName;
    state.seal.entries = hashedEntries;
    state.seal.hygiene = hygiene;
    state.seal.bagFiles = bagFiles;
    state.seal.elapsedMs = performance.now() - startedAt;

    hideProgress("seal");
    renderSealResults();
  } catch (err) {
    hideProgress("seal");
    showError(
      "seal",
      `Failed while hashing local files: ${err?.message || String(err)}. For very large multi-gigabyte WAV files, use the streaming Node CLI: npx @tapetown-audio/session-bag seal <folder>.`
    );
  }
}

function clearSeal() {
  state.seal.folderName = "";
  state.seal.entries = [];
  state.seal.hygiene = null;
  state.seal.bagFiles = null;
  clearError("seal");
  hideProgress("seal");
  $("seal-results").hidden = true;
  $("seal-clear-btn").disabled = true;
  $("seal-folder-input").value = "";
  const drop = $("seal-drop");
  drop.classList.remove("is-loaded");
  $("seal-drop-state").textContent = "ready";
  $("seal-drop-title").textContent = "Drop a session folder here, or click to select";
  $("seal-drop-meta").textContent =
    "Scans WAV/BWF/RF64/AIFF headers, runs 6 NARAS archival checks, and hashes every file with SHA-256 locally.";
}

async function loadSyntheticSealDemo() {
  setMetadataForm({
    artist: "North Coast Quartet",
    project: "Harbor Tapes (Demo Session)",
    engineer: "Rasmus Bredvig",
    studio: "Tapetown Studio",
    bpm: "122",
    externalIdentifier: "TT-DEMO-01",
    date: todayIsoDate(),
    notes: "Synthetic 4-track 48 kHz / 24-bit WAV demo session generated locally in memory.",
  });

  const kick = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 60 });
  const snare = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 185 });
  const bass = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 82 });
  const refMix = buildSyntheticWav({ sampleRate: 48000, channels: 2, bitDepth: 24, durationSec: 0.5, frequencyHz: 440 });

  const items = [
    { relPath: "Stems/01_Kick.wav", size: kick.byteLength, bytes: kick },
    { relPath: "Stems/02_Snare.wav", size: snare.byteLength, bytes: snare },
    { relPath: "Stems/03_Bass.wav", size: bass.byteLength, bytes: bass },
    { relPath: "Mix/HarborTapes_FinalMix_48k24b.wav", size: refMix.byteLength, bytes: refMix },
  ];

  await runSealPipeline("HarborTapes_Session_Demo", items);
}

// --- TAB 2: VERIFY ARCHIVE (BIT-ROT CHECK) ---
function recomputeVerifyReport() {
  if (!state.verify.manifestText) return;
  const allowUntracked = $("verify-allow-untracked").checked;
  state.verify.report = verifyBagEntries({
    manifestText: state.verify.manifestText,
    actualEntries: state.verify.actualEntries,
    allowUntracked,
  });
  renderVerifyResults();
}

function buildVerifyPlainReport() {
  const r = state.verify.report;
  if (!r) return "";
  const lines = [];
  lines.push(`SESSION-BAG VERIFY REPORT: ${state.verify.folderName}`);
  lines.push(`Status: ${r.ok ? "PASS (ALL FILES INTACT)" : "FAIL (INTEGRITY ISSUES DETECTED)"}`);
  lines.push(
    `Summary: ${r.summary.passed}/${r.summary.totalManifest} intact, ${r.summary.corrupted} corrupted, ${r.summary.missing} missing, ${r.summary.untracked} untracked`
  );
  if (state.verify.bagInfo) {
    const bi = state.verify.bagInfo;
    const metaPairs = ["Artist", "Project", "Bagging-Date", "Payload-Oxum", "Engineer", "Studio"]
      .filter((k) => bi[k])
      .map((k) => `${k}: ${bi[k]}`);
    if (metaPairs.length > 0) lines.push(`Bag-Info: ${metaPairs.join(" | ")}`);
  }
  lines.push("");
  for (const item of r.results) {
    const path = item.actualPath || item.manifestPath || "(unknown)";
    lines.push(`[${item.status}] ${path}`);
    if (item.status === "CORRUPTED") {
      lines.push(`  expected: ${item.expectedSha256}`);
      lines.push(`  actual:   ${item.actualSha256}`);
    } else if (item.status === "MISSING") {
      lines.push(`  expected: ${item.expectedSha256}`);
    } else if (item.actualSha256) {
      lines.push(`  sha256:   ${item.actualSha256}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderVerifyResults() {
  const { report, bagInfo, folderName, demoNote, elapsedMs } = state.verify;
  if (!report) return;

  $("verify-results").hidden = false;
  $("verify-clear-btn").disabled = false;

  const drop = $("verify-drop");
  drop.classList.add("is-loaded");
  $("verify-drop-state").textContent = report.ok ? "intact" : "failed";
  $("verify-drop-title").textContent = folderName;
  $("verify-drop-meta").textContent = `Checked ${report.summary.totalManifest} manifest entries against ${state.verify.actualEntries.length} local files in ${(elapsedMs / 1000).toFixed(2)} s.`;

  const banner = $("verify-banner");
  banner.className = `verdict-banner ${report.ok ? "is-pass" : "is-fail"}`;
  const titleEl = $("verify-verdict-title");
  const subEl = $("verify-verdict-sub");
  const statusBadge = $("verify-status-badge");

  if (report.ok) {
    titleEl.textContent = "ALL FILES INTACT";
    subEl.textContent = `Every archived file (${report.summary.passed}/${report.summary.totalManifest}) matches its original SHA-256 digest byte for byte.`;
    statusBadge.textContent = "PASS";
    statusBadge.className = "badge badge-pass";
  } else {
    const parts = [];
    if (report.summary.corrupted > 0) parts.push(`${report.summary.corrupted} corrupted`);
    if (report.summary.missing > 0) parts.push(`${report.summary.missing} missing`);
    if (report.summary.untracked > 0 && !$("verify-allow-untracked").checked) {
      parts.push(`${report.summary.untracked} untracked`);
    }
    if (report.summary.parseErrors > 0) parts.push(`${report.summary.parseErrors} manifest parse errors`);
    titleEl.textContent = "INTEGRITY FAILURE DETECTED";
    subEl.textContent = `Archive verification failed: ${parts.join(", ") || "empty or invalid manifest"}.`;
    statusBadge.textContent = "FAIL";
    statusBadge.className = "badge badge-fail";
  }

  const demoBox = $("verify-demo-note");
  if (demoNote) {
    demoBox.hidden = false;
    $("verify-demo-note-text").textContent = demoNote;
  } else {
    demoBox.hidden = true;
  }

  $("verify-count-passed").textContent = `${report.summary.passed} / ${report.summary.totalManifest} intact`;
  $("verify-elapsed").textContent = `verified locally in ${(elapsedMs / 1000).toFixed(2)} s`;

  const corrEl = $("verify-count-corrupted");
  corrEl.textContent = `Corrupted: ${report.summary.corrupted}`;
  corrEl.className = report.summary.corrupted > 0 ? "num val-fail" : "num muted";

  const missEl = $("verify-count-missing");
  missEl.textContent = `Missing: ${report.summary.missing}`;
  missEl.className = report.summary.missing > 0 ? "num val-fail" : "num muted";

  const untEl = $("verify-count-untracked");
  untEl.textContent = `Untracked: ${report.summary.untracked}`;
  untEl.className = report.summary.untracked > 0 ? "num val-warn" : "num muted";

  const bagRow = $("verify-baginfo-row");
  if (bagInfo && Object.keys(bagInfo).length > 0) {
    const metaParts = ["Artist", "Project", "Bagging-Date", "Payload-Oxum", "Engineer", "Studio"]
      .filter((k) => bagInfo[k])
      .map((k) => `${k}: ${bagInfo[k]}`);
    if (metaParts.length > 0) {
      bagRow.hidden = false;
      $("verify-baginfo-text").textContent = metaParts.join(" / ");
    } else {
      bagRow.hidden = true;
    }
  } else {
    bagRow.hidden = true;
  }

  // Sort issues to the top so bit-rot or missing files are immediately visible
  const order = { CORRUPTED: 0, MISSING: 1, UNTRACKED: 2, PASS: 3 };
  const sortedRows = [...report.results].sort((a, b) => {
    const oa = order[a.status] ?? 9;
    const ob = order[b.status] ?? 9;
    if (oa !== ob) return oa - ob;
    const pa = a.actualPath || a.manifestPath || "";
    const pb = b.actualPath || b.manifestPath || "";
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });

  const tbody = $("verify-table-body");
  tbody.innerHTML = sortedRows
    .map((item) => {
      const path = item.actualPath || item.manifestPath || "";
      const sizeStr = typeof item.size === "number" ? formatBytes(item.size) : "--";
      let badgeCls = "badge-pass";
      let rowCls = "";
      let hashHtml = `<div class="hash-mono">${escapeHtml(item.actualSha256 || "")}</div>`;

      if (item.status === "CORRUPTED") {
        badgeCls = "badge-fail";
        rowCls = "row-corrupted";
        hashHtml = `
          <div class="hash-mono"><span class="hash-exp">expected: ${escapeHtml(item.expectedSha256)}</span></div>
          <div class="hash-mono"><span class="hash-act">actual:   ${escapeHtml(item.actualSha256)}</span></div>
        `;
      } else if (item.status === "MISSING") {
        badgeCls = "badge-fail";
        rowCls = "row-missing";
        hashHtml = `<div class="hash-mono">expected: ${escapeHtml(item.expectedSha256)} (file missing from folder)</div>`;
      } else if (item.status === "UNTRACKED") {
        badgeCls = "badge-warn";
        rowCls = "row-untracked";
        hashHtml = `<div class="hash-mono">not listed in manifest-sha256.txt (${escapeHtml((item.actualSha256 || "").slice(0, 16))}...)</div>`;
      }

      return `
        <tr class="${rowCls}">
          <td><span class="badge ${badgeCls}">${escapeHtml(item.status)}</span></td>
          <td class="bright">${escapeHtml(path)}</td>
          <td class="num muted">${escapeHtml(sizeStr)}</td>
          <td>${hashHtml}</td>
        </tr>
      `;
    })
    .join("");
}

async function runVerifyPipeline(folderName, rawItems, demoNote = "") {
  clearError("verify");
  $("verify-results").hidden = true;

  const manifestItem = rawItems.find((item) => normalizePath(item.relPath) === "manifest-sha256.txt");
  if (!manifestItem) {
    showError(
      "verify",
      "No manifest-sha256.txt found at the root of the selected folder. Seal the folder first (or drop the parent archive folder containing manifest-sha256.txt)."
    );
    return;
  }

  const startedAt = performance.now();
  try {
    const manifestText = await readItemText(manifestItem);

    let bagInfo = null;
    const bagInfoItem = rawItems.find((item) => normalizePath(item.relPath) === "bag-info.txt");
    if (bagInfoItem) {
      bagInfo = parseBagInfoTxt(await readItemText(bagInfoItem));
    }

    const payloadItems = rawItems
      .filter((item) => !isBagTagFile(item.relPath))
      .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

    const actualEntries = [];
    for (let i = 0; i < payloadItems.length; i++) {
      const item = payloadItems[i];
      showProgress(
        "verify",
        i,
        payloadItems.length,
        `Re-hashing ${i + 1} / ${payloadItems.length}: ${item.relPath} (${formatBytes(item.size)})`
      );
      await nextFrame();

      const bytes = await readItemBytes(item);
      const sha256 = await sha256Hex(bytes);
      actualEntries.push({
        relPath: item.relPath,
        size: item.size,
        sha256,
      });
    }

    showProgress("verify", payloadItems.length, payloadItems.length, "Comparing SHA-256 digests...");
    await nextFrame();

    state.verify.folderName = folderName;
    state.verify.manifestText = manifestText;
    state.verify.bagInfo = bagInfo;
    state.verify.actualEntries = actualEntries;
    state.verify.demoNote = demoNote;
    state.verify.elapsedMs = performance.now() - startedAt;

    hideProgress("verify");
    recomputeVerifyReport();
  } catch (err) {
    hideProgress("verify");
    showError(
      "verify",
      `Failed while verifying local archive: ${err?.message || String(err)}. For very large multi-gigabyte folders, use: npx @tapetown-audio/session-bag verify <folder>.`
    );
  }
}

function clearVerify() {
  state.verify.folderName = "";
  state.verify.manifestText = "";
  state.verify.bagInfo = null;
  state.verify.actualEntries = [];
  state.verify.report = null;
  state.verify.demoNote = "";
  clearError("verify");
  hideProgress("verify");
  $("verify-results").hidden = true;
  $("verify-clear-btn").disabled = true;
  $("verify-folder-input").value = "";
  const drop = $("verify-drop");
  drop.classList.remove("is-loaded");
  $("verify-drop-state").textContent = "ready";
  $("verify-drop-title").textContent = "Drop an archived folder here, or click to select";
  $("verify-drop-meta").textContent =
    "Re-hashes every file locally with SHA-256 and checks for corrupted bytes, missing tracks, or untracked additions.";
}

async function loadSyntheticVerifyDemo({ injectBitRot }) {
  const kick = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.4, frequencyHz: 60 });
  const snare = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.4, frequencyHz: 185 });
  const bass = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.4, frequencyHz: 82 });
  const refMix = buildSyntheticWav({ sampleRate: 48000, channels: 2, bitDepth: 24, durationSec: 0.4, frequencyHz: 440 });

  const cleanFiles = [
    { relPath: "Stems/01_Kick.wav", size: kick.byteLength, bytes: kick },
    { relPath: "Stems/02_Snare.wav", size: snare.byteLength, bytes: snare },
    { relPath: "Stems/03_Bass.wav", size: bass.byteLength, bytes: bass },
    { relPath: "Mix/HarborTapes_FinalMix_48k24b.wav", size: refMix.byteLength, bytes: refMix },
  ];

  // Seal the clean archive first using real SHA-256
  const sealedEntries = [];
  for (const f of cleanFiles) {
    sealedEntries.push({
      relPath: f.relPath,
      size: f.size,
      sha256: await sha256Hex(f.bytes),
    });
  }

  const bagFiles = createBagFiles({
    entries: sealedEntries,
    metadata: {
      artist: "North Coast Quartet",
      project: "Harbor Tapes (Bit-Rot Demo)",
      engineer: "Rasmus Bredvig",
      studio: "Tapetown Studio",
      baggingDate: todayIsoDate(),
    },
  });

  // Optionally flip 1 single bit (LSB at byte offset 100) in Stems/02_Snare.wav
  const onDiskFiles = cleanFiles.map((f) => ({ ...f, bytes: new Uint8Array(f.bytes) }));
  let demoNote = "";
  if (injectBitRot) {
    const snareFile = onDiskFiles.find((f) => f.relPath === "Stems/02_Snare.wav");
    const beforeByte = snareFile.bytes[100];
    snareFile.bytes[100] = beforeByte ^ 0x01;
    const afterByte = snareFile.bytes[100];
    demoNote = `Flipped 1 single bit at byte offset 100 inside Stems/02_Snare.wav (0x${beforeByte
      .toString(16)
      .padStart(2, "0")} -> 0x${afterByte
      .toString(16)
      .padStart(2, "0")}). Exact file size (${formatBytes(
      snareFile.size
    )}) and WAV header stayed identical, yet SHA-256 caught the corruption immediately.`;
  }

  const droppedItems = [
    ...onDiskFiles,
    { relPath: "manifest-sha256.txt", size: bagFiles.manifestSha256Txt.length, text: bagFiles.manifestSha256Txt },
    { relPath: "bagit.txt", size: bagFiles.bagitTxt.length, text: bagFiles.bagitTxt },
    { relPath: "bag-info.txt", size: bagFiles.bagInfoTxt.length, text: bagFiles.bagInfoTxt },
    { relPath: "SESSION_INFO.md", size: bagFiles.sessionInfoMd.length, text: bagFiles.sessionInfoMd },
  ];

  await runVerifyPipeline(
    injectBitRot ? "HarborTapes_Archive_BitRotDemo" : "HarborTapes_Archive_IntactDemo",
    droppedItems,
    demoNote
  );
}

// --- Wire drop zone helper ---
function wireFolderDrop(dropEl, inputEl, onExtracted) {
  dropEl.addEventListener("click", () => inputEl.click());
  dropEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      inputEl.click();
    }
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropEl.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropEl.classList.add("is-dragover");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    dropEl.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropEl.classList.remove("is-dragover");
    });
  });

  dropEl.addEventListener("drop", async (e) => {
    const { rootName, items } = await extractDroppedItems(e.dataTransfer);
    onExtracted(rootName, items);
  });

  inputEl.addEventListener("change", () => {
    if (!inputEl.files || inputEl.files.length === 0) return;
    const { rootName, items } = extractInputFiles(inputEl.files);
    onExtracted(rootName, items);
  });
}

// --- Init ---
document.addEventListener("DOMContentLoaded", () => {
  $("meta-date").value = todayIsoDate();

  // Mode buttons
  $("tab-seal").addEventListener("click", () => switchMode("seal"));
  $("tab-verify").addEventListener("click", () => switchMode("verify"));

  // Tab 1 controls
  wireFolderDrop($("seal-drop"), $("seal-folder-input"), (rootName, items) => {
    runSealPipeline(rootName, items);
  });
  $("seal-select-btn").addEventListener("click", () => $("seal-folder-input").click());
  $("seal-demo-btn").addEventListener("click", () => loadSyntheticSealDemo());
  $("seal-clear-btn").addEventListener("click", () => clearSeal());

  // Live metadata updates rebuild bag-info.txt and SESSION_INFO.md instantly
  ["meta-artist", "meta-project", "meta-engineer", "meta-studio", "meta-bpm", "meta-id", "meta-date", "meta-notes"].forEach(
    (id) => {
      $(id).addEventListener("input", () => rebuildSealOutputs());
    }
  );

  // Download buttons
  document.querySelectorAll("[data-download]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.download;
      const content = getSealFileContent(name);
      if (content) downloadTextFile(name, content);
    });
  });

  $("download-all-btn").addEventListener("click", () => {
    const names = ["manifest-sha256.txt", "bagit.txt", "bag-info.txt", "SESSION_INFO.md"];
    names.forEach((name, idx) => {
      const content = getSealFileContent(name);
      if (content) {
        setTimeout(() => downloadTextFile(name, content), idx * 140);
      }
    });
  });

  // Preview tabs & copy
  document.querySelectorAll("[data-preview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.seal.activePreview = btn.dataset.preview;
      renderSealPreview();
    });
  });

  $("copy-preview-btn").addEventListener("click", async () => {
    const content = getSealFileContent(state.seal.activePreview);
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      const btn = $("copy-preview-btn");
      btn.textContent = "Copied";
      setTimeout(() => {
        btn.textContent = "Copy text";
      }, 1500);
    } catch {
      // Clipboard blocked in non-secure context; ignore silently
    }
  });

  // Tab 2 controls
  wireFolderDrop($("verify-drop"), $("verify-folder-input"), (rootName, items) => {
    runVerifyPipeline(rootName, items, "");
  });
  $("verify-select-btn").addEventListener("click", () => $("verify-folder-input").click());
  $("verify-bitrot-demo-btn").addEventListener("click", () => loadSyntheticVerifyDemo({ injectBitRot: true }));
  $("verify-clean-demo-btn").addEventListener("click", () => loadSyntheticVerifyDemo({ injectBitRot: false }));
  $("verify-clear-btn").addEventListener("click", () => clearVerify());
  $("verify-allow-untracked").addEventListener("change", () => recomputeVerifyReport());

  $("copy-verify-btn").addEventListener("click", async () => {
    const text = buildVerifyPlainReport();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const btn = $("copy-verify-btn");
      btn.textContent = "Copied";
      setTimeout(() => {
        btn.textContent = "Copy report";
      }, 1500);
    } catch {
      // Ignore if clipboard unavailable
    }
  });
});
