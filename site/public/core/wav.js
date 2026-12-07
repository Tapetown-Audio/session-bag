/**
 * Zero-dependency WAV (RIFF / RF64 / BWF / WAVE_FORMAT_EXTENSIBLE)
 * and AIFF / AIFC header parser for archival hygiene auditing.
 * Works on partial head buffers (e.g. first 64 KB) as well as full buffers.
 */

function readAscii(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Decode an 80-bit IEEE 754 extended float (used for AIFF sample rate).
 */
function readExtended80(view, offset) {
  const expon = ((view.getUint8(offset) & 0x7f) << 8) | view.getUint8(offset + 1);
  const sign = view.getUint8(offset) & 0x80 ? -1 : 1;
  const hiMant = view.getUint32(offset + 2, false);
  const loMant = view.getUint32(offset + 6, false);

  if (expon === 0 && hiMant === 0 && loMant === 0) return 0;
  if (expon === 0x7fff) return sign * Infinity;

  const exp = expon - 16383;
  const val = hiMant * Math.pow(2, exp - 31) + loMant * Math.pow(2, exp - 63);
  return sign * val;
}

/**
 * Parse a WAV (RIFF / RF64) header from a Uint8Array or ArrayBuffer.
 * @param {Uint8Array|ArrayBuffer} input
 * @param {number} [totalFileSize]
 */
export function parseWavHeader(input, totalFileSize) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) {
    return { valid: false, format: "WAV", error: "File smaller than 12-byte RIFF header" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffId = readAscii(view, 0, 4);
  const waveId = readAscii(view, 8, 4);

  if ((riffId !== "RIFF" && riffId !== "RF64") || waveId !== "WAVE") {
    return { valid: false, format: "WAV", error: "Not a valid RIFF/RF64 WAVE container" };
  }

  let sampleRate = 0;
  let channels = 0;
  let bitDepth = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let audioFormat = 0;
  let isFloat = false;
  let dataSize = 0;
  let ds64DataSize = 0;
  let foundFmt = false;
  let foundData = false;
  let hasBext = false;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataStart = offset + 8;

    if (chunkId === "ds64" && chunkDataStart + 24 <= bytes.byteLength) {
      // RF64 dataSize64 is at offset +8 inside ds64 payload
      const lo = view.getUint32(chunkDataStart + 8, true);
      const hi = view.getUint32(chunkDataStart + 12, true);
      ds64DataSize = hi * 4294967296 + lo;
    } else if (chunkId === "bext") {
      hasBext = true;
    } else if (chunkId === "fmt " && chunkDataStart + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(chunkDataStart, true);
      channels = view.getUint16(chunkDataStart + 2, true);
      sampleRate = view.getUint32(chunkDataStart + 4, true);
      byteRate = view.getUint32(chunkDataStart + 8, true);
      blockAlign = view.getUint16(chunkDataStart + 12, true);
      bitDepth = view.getUint16(chunkDataStart + 14, true);
      isFloat = audioFormat === 3;

      if (audioFormat === 0xfffe && chunkDataStart + 40 <= bytes.byteLength) {
        const validBits = view.getUint16(chunkDataStart + 18, true);
        if (validBits > 0) bitDepth = validBits;
        const subFormatTag = view.getUint16(chunkDataStart + 24, true);
        isFloat = subFormatTag === 3;
      }
      foundFmt = true;
    } else if (chunkId === "data") {
      dataSize = chunkSize === 0xffffffff && ds64DataSize > 0 ? ds64DataSize : chunkSize;
      foundData = true;
      if (foundFmt) break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    if (chunkDataStart + paddedSize <= offset) break;
    offset = chunkDataStart + paddedSize;
  }

  if (!foundFmt || sampleRate <= 0 || channels <= 0) {
    return { valid: false, format: "WAV", error: "Missing or invalid WAV fmt chunk" };
  }

  let durationSec = null;
  if (foundData && byteRate > 0) {
    durationSec = dataSize / byteRate;
  } else if (typeof totalFileSize === "number" && totalFileSize > 44 && byteRate > 0) {
    durationSec = Math.max(0, (totalFileSize - 44) / byteRate);
  }

  return {
    valid: true,
    format: hasBext ? "BWF" : riffId === "RF64" ? "RF64" : "WAV",
    sampleRate,
    channels,
    bitDepth,
    isFloat,
    blockAlign,
    dataSize: foundData ? dataSize : null,
    durationSec,
    hasBext,
  };
}

/**
 * Parse an AIFF / AIFC header from a Uint8Array or ArrayBuffer.
 * @param {Uint8Array|ArrayBuffer} input
 */
export function parseAiffHeader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) {
    return { valid: false, format: "AIFF", error: "File smaller than 12-byte FORM header" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formId = readAscii(view, 0, 4);
  const aiffId = readAscii(view, 8, 4);

  if (formId !== "FORM" || (aiffId !== "AIFF" && aiffId !== "AIFC")) {
    return { valid: false, format: "AIFF", error: "Not a valid FORM AIFF/AIFC container" };
  }

  let channels = 0;
  let numSampleFrames = 0;
  let bitDepth = 0;
  let sampleRate = 0;
  let isFloat = false;
  let foundComm = false;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, false);
    const chunkDataStart = offset + 8;

    if (chunkId === "COMM" && chunkDataStart + 18 <= bytes.byteLength) {
      channels = view.getUint16(chunkDataStart, false);
      numSampleFrames = view.getUint32(chunkDataStart + 2, false);
      bitDepth = view.getUint16(chunkDataStart + 6, false);
      sampleRate = Math.round(readExtended80(view, chunkDataStart + 8));
      if (aiffId === "AIFC" && chunkDataStart + 22 <= bytes.byteLength) {
        const compType = readAscii(view, chunkDataStart + 18, 4);
        isFloat = compType === "fl32" || compType === "FL32" || compType === "fl64" || compType === "FL64";
      }
      foundComm = true;
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    if (chunkDataStart + paddedSize <= offset) break;
    offset = chunkDataStart + paddedSize;
  }

  if (!foundComm || sampleRate <= 0 || channels <= 0) {
    return { valid: false, format: aiffId, error: "Missing or invalid AIFF COMM chunk" };
  }

  return {
    valid: true,
    format: aiffId,
    sampleRate,
    channels,
    bitDepth,
    isFloat,
    durationSec: sampleRate > 0 ? numSampleFrames / sampleRate : null,
    hasBext: false,
  };
}

/**
 * Auto-detect and parse WAV or AIFF audio header bytes.
 * @param {Uint8Array|ArrayBuffer} input
 * @param {number} [totalFileSize]
 */
export function parseAudioHeader(input, totalFileSize) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = readAscii(view, 0, 4);
  if (magic === "RIFF" || magic === "RF64") {
    return parseWavHeader(bytes, totalFileSize);
  }
  if (magic === "FORM") {
    return parseAiffHeader(bytes);
  }
  return null;
}

/**
 * Synthesize a minimal, valid PCM WAV buffer (for testing and browser demos).
 * @param {object} [opts]
 * @param {number} [opts.sampleRate=48000]
 * @param {number} [opts.channels=1]
 * @param {number} [opts.bitDepth=24]
 * @param {number} [opts.durationSec=1]
 * @param {number} [opts.frequencyHz=440]
 * @param {number} [opts.amplitude=0.25]
 * @returns {Uint8Array}
 */
export function buildSyntheticWav({
  sampleRate = 48000,
  channels = 1,
  bitDepth = 24,
  durationSec = 1,
  frequencyHz = 440,
  amplitude = 0.25,
} = {}) {
  const bytesPerSample = bitDepth / 8;
  const numFrames = Math.max(1, Math.round(sampleRate * durationSec));
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const totalSize = 44 + dataSize;

  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const out = new Uint8Array(buf);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, totalSize - 8, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < numFrames; i++) {
    const t = i / sampleRate;
    const sample = Math.sin(2 * Math.PI * frequencyHz * t) * amplitude;
    for (let ch = 0; ch < channels; ch++) {
      if (bitDepth === 16) {
        const s = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
        view.setInt16(pos, s, true);
        pos += 2;
      } else if (bitDepth === 24) {
        const s = Math.max(-8388608, Math.min(8388607, Math.round(sample * 8388607)));
        out[pos] = s & 0xff;
        out[pos + 1] = (s >> 8) & 0xff;
        out[pos + 2] = (s >> 16) & 0xff;
        pos += 3;
      } else if (bitDepth === 32) {
        const s = Math.max(-2147483648, Math.min(2147483647, Math.round(sample * 2147483647)));
        view.setInt32(pos, s, true);
        pos += 4;
      }
    }
  }

  return out;
}
