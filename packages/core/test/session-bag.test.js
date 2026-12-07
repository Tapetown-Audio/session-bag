import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  parseWavHeader,
  parseAudioHeader,
  buildSyntheticWav,
  sha256Hex,
  sha256FallbackHex,
  formatBagitTxt,
  formatBagInfoTxt,
  parseBagInfoTxt,
  formatManifestSha256,
  parseManifestSha256,
  verifyBagEntries,
  auditSessionHygiene,
  generateSessionInfoMarkdown,
  hashFileNode,
  checkDirectory,
  sealDirectory,
  verifyDirectory,
} from "../src/node.js";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = resolve(__dirname, "../bin/session-bag.mjs");

async function createTempSessionDir() {
  const dir = await mkdtemp(join(tmpdir(), "session-bag-test-"));
  await mkdir(join(dir, "Stems"), { recursive: true });
  await mkdir(join(dir, "Mix"), { recursive: true });

  const kick = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 60 });
  const snare = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 180 });
  const bass = buildSyntheticWav({ sampleRate: 48000, channels: 1, bitDepth: 24, durationSec: 0.5, frequencyHz: 82 });
  const refMix = buildSyntheticWav({ sampleRate: 48000, channels: 2, bitDepth: 24, durationSec: 0.5, frequencyHz: 440 });

  await writeFile(join(dir, "Stems", "01_Kick.wav"), kick);
  await writeFile(join(dir, "Stems", "02_Snare.wav"), snare);
  await writeFile(join(dir, "Stems", "03_Bass.wav"), bass);
  await writeFile(join(dir, "Mix", "Song_FinalMix_48k24b.wav"), refMix);

  return { dir, buffers: { kick, snare, bass, refMix } };
}

test("WAV header parser reads synthetic 24-bit 48 kHz mono and stereo WAVs accurately", () => {
  const wav = buildSyntheticWav({ sampleRate: 48000, channels: 2, bitDepth: 24, durationSec: 0.5 });
  const info = parseWavHeader(wav, wav.byteLength);
  assert.equal(info.valid, true);
  assert.equal(info.format, "WAV");
  assert.equal(info.sampleRate, 48000);
  assert.equal(info.channels, 2);
  assert.equal(info.bitDepth, 24);
  assert.equal(info.isFloat, false);
  assert.ok(Math.abs(info.durationSec - 0.5) < 0.001);

  const autoInfo = parseAudioHeader(wav);
  assert.equal(autoInfo.sampleRate, 48000);
});

test("SHA-256 Web Crypto, pure-JS fallback, and Node crypto match NIST test vector", async () => {
  const expectedAbc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const webHash = await sha256Hex("abc");
  const fallbackHash = sha256FallbackHex(new TextEncoder().encode("abc"));
  assert.equal(webHash, expectedAbc);
  assert.equal(fallbackHash, expectedAbc);

  const tmp = await mkdtemp(join(tmpdir(), "session-bag-hash-"));
  try {
    const p = join(tmp, "abc.txt");
    await writeFile(p, "abc", "utf8");
    const nodeHash = await hashFileNode(p);
    assert.equal(nodeHash, expectedAbc);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("RFC 8493 bagit.txt, bag-info.txt, and manifest-sha256.txt format and parse cleanly", () => {
  const bagit = formatBagitTxt();
  assert.equal(bagit, "BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n");

  const bagInfo = formatBagInfoTxt({
    sourceOrganization: "Tapetown Studio",
    baggingDate: "2026-12-06",
    payloadOctets: 123456,
    payloadCount: 4,
    externalIdentifier: "TT-2026-01",
    artist: "The Test Band",
    project: "Live Tape Session",
    engineer: "Rasmus Bredvig",
    studio: "Tapetown Studio",
  });
  const parsedInfo = parseBagInfoTxt(bagInfo);
  assert.equal(parsedInfo["Source-Organization"], "Tapetown Studio");
  assert.equal(parsedInfo["Bagging-Date"], "2026-12-06");
  assert.equal(parsedInfo["Payload-Oxum"], "123456.4");
  assert.equal(parsedInfo["External-Identifier"], "TT-2026-01");
  assert.equal(parsedInfo["Artist"], "The Test Band");
  assert.equal(parsedInfo["Project"], "Live Tape Session");
  assert.equal(parsedInfo["Engineer"], "Rasmus Bredvig");
  assert.equal(parsedInfo["Studio"], "Tapetown Studio");

  const manifest = formatManifestSha256([
    { relPath: "Stems/02_Snare.wav", sha256: "b".repeat(64) },
    { relPath: "Stems/01_Kick.wav", sha256: "a".repeat(64) },
  ]);
  assert.equal(
    manifest,
    `${"a".repeat(64)}  data/Stems/01_Kick.wav\n${"b".repeat(64)}  data/Stems/02_Snare.wav\n`
  );

  const parsedManifest = parseManifestSha256(manifest);
  assert.equal(parsedManifest.errors.length, 0);
  assert.equal(parsedManifest.entries.length, 2);
  assert.equal(parsedManifest.entries[0].path, "data/Stems/01_Kick.wav");
});

test("seal -> verify passes on a real temp session folder without modifying WAV bytes", async () => {
  const { dir, buffers } = await createTempSessionDir();
  try {
    const sealResult = await sealDirectory(dir, {
      metadata: {
        artist: "Signal Test",
        project: "Session Archive 01",
        engineer: "Rasmus Bredvig",
        studio: "Tapetown Studio",
        bpm: "126",
        externalIdentifier: "ST-001",
        notes: "Consolidated from bar 1 at 48 kHz / 24-bit.",
      },
    });

    assert.equal(sealResult.payloadCount, 4);
    assert.deepEqual(
      sealResult.filesWritten.sort(),
      ["SESSION_INFO.md", "bag-info.txt", "bagit.txt", "manifest-sha256.txt"]
    );
    assert.equal(sealResult.hygiene.status, "PASS");

    // Verify original WAV bytes are strictly untouched (non-destructive)
    const kickAfter = await readFile(join(dir, "Stems", "01_Kick.wav"));
    assert.equal(Buffer.compare(kickAfter, Buffer.from(buffers.kick)), 0);

    // Verify generated BagIt files exist and match RFC 8493 format
    const bagitTxt = await readFile(join(dir, "bagit.txt"), "utf8");
    assert.match(bagitTxt, /BagIt-Version: 1\.0/);
    assert.match(bagitTxt, /Tag-File-Character-Encoding: UTF-8/);

    const manifestTxt = await readFile(join(dir, "manifest-sha256.txt"), "utf8");
    assert.match(manifestTxt, /[0-9a-f]{64}  data\/Stems\/01_Kick\.wav/);

    const verifyResult = await verifyDirectory(dir);
    assert.equal(verifyResult.ok, true);
    assert.equal(verifyResult.status, "PASS");
    assert.equal(verifyResult.summary.passed, 4);
    assert.equal(verifyResult.summary.corrupted, 0);
    assert.equal(verifyResult.summary.missing, 0);
    assert.equal(verifyResult.summary.untracked, 0);
    assert.equal(verifyResult.bagInfo?.Artist, "Signal Test");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("flipping 1 single byte inside an archived WAV is caught as CORRUPTED", async () => {
  const { dir } = await createTempSessionDir();
  try {
    await sealDirectory(dir, { metadata: { artist: "BitRot Band", project: "Tape 02" } });

    // Flip 1 byte in the audio payload of Stems/02_Snare.wav
    const snarePath = join(dir, "Stems", "02_Snare.wav");
    const raw = await readFile(snarePath);
    const corrupted = Buffer.from(raw);
    corrupted[100] = corrupted[100] ^ 0x01; // single bit flip!
    await writeFile(snarePath, corrupted);

    const verifyResult = await verifyDirectory(dir);
    assert.equal(verifyResult.ok, false);
    assert.equal(verifyResult.status, "FAIL");
    assert.equal(verifyResult.summary.passed, 3);
    assert.equal(verifyResult.summary.corrupted, 1);
    assert.equal(verifyResult.corrupted[0].actualPath, "Stems/02_Snare.wav");
    assert.notEqual(verifyResult.corrupted[0].expectedSha256, verifyResult.corrupted[0].actualSha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("deleting 1 archived file is caught as MISSING", async () => {
  const { dir } = await createTempSessionDir();
  try {
    await sealDirectory(dir);
    await rm(join(dir, "Stems", "03_Bass.wav"));

    const verifyResult = await verifyDirectory(dir);
    assert.equal(verifyResult.ok, false);
    assert.equal(verifyResult.summary.passed, 3);
    assert.equal(verifyResult.summary.missing, 1);
    assert.equal(verifyResult.missing[0].manifestPath, "data/Stems/03_Bass.wav");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("adding an extra file after archiving is caught as UNTRACKED", async () => {
  const { dir } = await createTempSessionDir();
  try {
    await sealDirectory(dir);
    await writeFile(join(dir, "Stems", "99_ExtraTake.wav"), buildSyntheticWav({ durationSec: 0.1 }));

    const verifyResult = await verifyDirectory(dir);
    assert.equal(verifyResult.ok, false);
    assert.equal(verifyResult.summary.passed, 4);
    assert.equal(verifyResult.summary.untracked, 1);
    assert.equal(verifyResult.untracked[0].actualPath, "Stems/99_ExtraTake.wav");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("standard RFC 8493 data/ folder bag seals without double data/data/ prefix and verifies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "session-bag-rfc-"));
  try {
    await mkdir(join(dir, "data", "Stems"), { recursive: true });
    await writeFile(join(dir, "data", "Stems", "01_Guitar.wav"), buildSyntheticWav({ durationSec: 0.2 }));
    await writeFile(join(dir, "data", "FinalMix.wav"), buildSyntheticWav({ channels: 2, durationSec: 0.2 }));

    const seal = await sealDirectory(dir);
    assert.ok(!seal.bagFiles.manifestSha256Txt.includes("data/data/"));
    assert.ok(seal.bagFiles.manifestSha256Txt.includes("data/Stems/01_Guitar.wav"));

    const verify = await verifyDirectory(dir);
    assert.equal(verify.ok, true);
    assert.equal(verify.summary.passed, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("NARAS P&E Wing hygiene checks catch junk files, portability issues, missing ref mix, and lossy-only audio", () => {
  // 1. Junk + missing reference mix + non-ASCII + forbidden Windows char
  const messyReport = auditSessionHygiene([
    { relPath: "01_Kick.wav", size: 100000, wavInfo: { valid: true, format: "WAV", sampleRate: 48000, channels: 1, bitDepth: 24, isFloat: false, durationSec: 180 } },
    { relPath: "02_Snare:Top.wav", size: 100000, wavInfo: { valid: true, format: "WAV", sampleRate: 48000, channels: 1, bitDepth: 24, isFloat: false, durationSec: 180 } },
    { relPath: "03_Vøcal.wav", size: 100000, wavInfo: { valid: true, format: "WAV", sampleRate: 48000, channels: 1, bitDepth: 24, isFloat: false, durationSec: 180 } },
    { relPath: ".DS_Store", size: 4096 },
    { relPath: "WaveCache.wfm", size: 8192 },
    { relPath: "01_Kick.wav.reapeaks", size: 2048 },
    { relPath: "Fade Files/fade001.wav", size: 1024 },
    { relPath: "Backup/Session_Auto.ptx", size: 50000 },
  ]);

  assert.equal(messyReport.status, "FAIL");
  const byId = Object.fromEntries(messyReport.checks.map((c) => [c.id, c]));
  assert.equal(byId.junk_files.status, "WARN");
  assert.equal(byId.junk_files.items.length, 5);
  assert.equal(byId.reference_mix.status, "WARN");
  assert.equal(byId.path_portability.status, "FAIL");
  assert.ok(byId.path_portability.items.some((s) => s.includes("02_Snare:Top.wav")));
  assert.ok(byId.path_portability.items.some((s) => s.includes("03_Vøcal.wav")));

  // 2. Lossy-only audio + DAW project without lossless stems
  const lossyOnlyReport = auditSessionHygiene([
    { relPath: "Song.ptx", size: 250000 },
    { relPath: "RoughMix.mp3", size: 4500000 },
  ]);
  const lossyById = Object.fromEntries(lossyOnlyReport.checks.map((c) => [c.id, c]));
  assert.equal(lossyById.stems_present.status, "FAIL");
  assert.equal(lossyById.lossless_audio.status, "FAIL");

  // 3. Mixed sample rates + inconsistent zero-start lengths
  const mixedRateReport = auditSessionHygiene([
    { relPath: "01_Kick.wav", size: 100000, wavInfo: { valid: true, format: "WAV", sampleRate: 48000, channels: 1, bitDepth: 24, isFloat: false, durationSec: 200 } },
    { relPath: "02_Snare.wav", size: 100000, wavInfo: { valid: true, format: "WAV", sampleRate: 44100, channels: 1, bitDepth: 24, isFloat: false, durationSec: 200 } },
    { relPath: "FinalMix.wav", size: 200000, wavInfo: { valid: true, format: "WAV", sampleRate: 48000, channels: 2, bitDepth: 24, isFloat: false, durationSec: 200 } },
  ]);
  assert.equal(
    mixedRateReport.checks.find((c) => c.id === "audio_consistency").status,
    "WARN"
  );
});

test("SESSION_INFO.md output includes artist, project, BPM, sample rate, bit depth, engineer, studio, date, and notes", () => {
  const hygiene = auditSessionHygiene([
    { relPath: "Stems/01_Drums.wav", size: 5000000, wavInfo: { valid: true, format: "WAV", sampleRate: 96000, channels: 2, bitDepth: 24, isFloat: false, durationSec: 215 } },
    { relPath: "Stems/02_Bass.wav", size: 2500000, wavInfo: { valid: true, format: "WAV", sampleRate: 96000, channels: 1, bitDepth: 24, isFloat: false, durationSec: 215 } },
    { relPath: "Mix/Track01_FinalMix.wav", size: 5000000, wavInfo: { valid: true, format: "WAV", sampleRate: 96000, channels: 2, bitDepth: 24, isFloat: false, durationSec: 215 } },
  ]);

  const md = generateSessionInfoMarkdown(
    {
      artist: "North Coast Quartet",
      project: "Harbor Tapes",
      date: "2026-12-06",
      bpm: "118",
      engineer: "Gustav Scheel",
      studio: "Tapetown Studio",
      notes: "Tracked live to 2-inch tape and printed at 96 kHz.",
    },
    hygiene,
    { payloadOctets: 12500000, payloadCount: 3 }
  );

  assert.match(md, /\*\*Artist:\*\* North Coast Quartet/);
  assert.match(md, /\*\*Album \/ Song \/ Project:\*\* Harbor Tapes/);
  assert.match(md, /\*\*Archive Date:\*\* 2026-12-06/);
  assert.match(md, /\*\*BPM \/ Tempo:\*\* 118/);
  assert.match(md, /\*\*Engineer:\*\* Gustav Scheel/);
  assert.match(md, /\*\*Studio:\*\* Tapetown Studio/);
  assert.match(md, /\*\*Sample Rate\(s\):\*\* 96000 Hz/);
  assert.match(md, /\*\*Bit Depth\(s\):\*\* 24-bit/);
  assert.match(md, /\*\*Payload-Oxum:\*\* `12500000\.3`/);
  assert.match(md, /Tracked live to 2-inch tape/);
});

test("CLI end-to-end: check, seal, verify PASS (exit 0), and verify bit-rot FAIL (exit 1)", async () => {
  const { dir } = await createTempSessionDir();
  try {
    // 1. session-bag check
    const checkRun = await execFileAsync(process.execPath, [
      CLI_PATH,
      "check",
      dir,
      "--artist",
      "CLI Band",
      "--project",
      "EP Master",
      "--bpm",
      "132",
    ]);
    assert.match(checkRun.stdout, /SESSION-BAG CHECK:/);
    assert.match(checkRun.stdout, /Hygiene Status: PASS/);
    assert.match(checkRun.stdout, /\*\*Artist:\*\* CLI Band/);

    // 2. session-bag seal
    const sealRun = await execFileAsync(process.execPath, [
      CLI_PATH,
      "seal",
      dir,
      "--artist",
      "CLI Band",
      "--project",
      "EP Master",
      "--engineer",
      "Rasmus Bredvig",
      "--studio",
      "Tapetown Studio",
    ]);
    assert.match(sealRun.stdout, /SESSION-BAG SEAL:/);
    assert.match(sealRun.stdout, /manifest-sha256\.txt/);

    // 3. session-bag verify (PASS, exit code 0)
    const verifyPass = await execFileAsync(process.execPath, [CLI_PATH, "verify", dir, "--json"]);
    const parsedPass = JSON.parse(verifyPass.stdout);
    assert.equal(parsedPass.ok, true);
    assert.equal(parsedPass.summary.passed, 4);

    // 4. Flip 1 byte in Stems/01_Kick.wav -> session-bag verify must exit non-zero (1)
    const kickPath = join(dir, "Stems", "01_Kick.wav");
    const raw = await readFile(kickPath);
    raw[64] = raw[64] ^ 0x80;
    await writeFile(kickPath, raw);

    let failedCode = 0;
    let failedStdout = "";
    try {
      await execFileAsync(process.execPath, [CLI_PATH, "verify", dir]);
    } catch (err) {
      failedCode = err.code;
      failedStdout = err.stdout;
    }
    assert.equal(failedCode, 1);
    assert.match(failedStdout, /\[CORRUPTED\] Stems\/01_Kick\.wav/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verifyBagEntries works directly in browser-safe mode (no Node fs)", async () => {
  const wavA = buildSyntheticWav({ durationSec: 0.1, frequencyHz: 220 });
  const wavB = buildSyntheticWav({ durationSec: 0.1, frequencyHz: 330 });
  const hashA = await sha256Hex(wavA);
  const hashB = await sha256Hex(wavB);

  const manifestText = formatManifestSha256([
    { relPath: "01_A.wav", sha256: hashA },
    { relPath: "02_B.wav", sha256: hashB },
  ]);

  // Corrupt 1 byte in wavB
  const wavBCorrupt = new Uint8Array(wavB);
  wavBCorrupt[50] ^= 1;
  const hashBCorrupt = await sha256Hex(wavBCorrupt);

  const report = verifyBagEntries({
    manifestText,
    actualEntries: [
      { relPath: "01_A.wav", size: wavA.byteLength, sha256: hashA },
      { relPath: "02_B.wav", size: wavBCorrupt.byteLength, sha256: hashBCorrupt },
    ],
  });

  assert.equal(report.ok, false);
  assert.equal(report.summary.passed, 1);
  assert.equal(report.summary.corrupted, 1);
  assert.equal(report.corrupted[0].actualPath, "02_B.wav");
});

test("parseManifestSha256 and parseBagInfoTxt tolerate UTF-8 BOM and CRLF line endings", () => {
  const hash = "c".repeat(64);
  const bomManifest = `\uFEFF${hash}  data/Stems/01_Kick.wav\r\n`;
  const parsed = parseManifestSha256(bomManifest);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].path, "data/Stems/01_Kick.wav");

  const bomInfo = "\uFEFFArtist: BOM Test\r\nProject: Tape 09\r\n";
  const info = parseBagInfoTxt(bomInfo);
  assert.equal(info.Artist, "BOM Test");
  assert.equal(info.Project, "Tape 09");
});

test("browser entry modules contain zero node:* imports", async () => {
  const browserFiles = ["index.js", "bagit.js", "hash.js", "hygiene.js", "wav.js"];
  for (const file of browserFiles) {
    const content = await readFile(resolve(__dirname, "../src", file), "utf8");
    assert.equal(/\bfrom\s+["']node:/.test(content), false, `${file} must not import node:* built-ins`);
  }
});
