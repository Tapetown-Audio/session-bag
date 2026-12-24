# Session Bag (`@tapetown-audio/session-bag`)

Session Bag makes a checksum for every file in a recording or mix session, so you can tell years later whether a WAV on the backup drive has changed. Use it at [archive.tapetownstudio.com](https://archive.tapetownstudio.com/).

Zero-dependency Recording Academy P&E Wing / NARAS DAW session archive hygiene auditor and RFC 8493 BagIt SHA-256 bit-rot verifier.

- **Web App (100% browser-local, zero uploads):** [archive.tapetownstudio.com](https://archive.tapetownstudio.com/)
- **CLI & ESM Package:** `@tapetown-audio/session-bag` (Node.js 18+ and modern browsers)
- **License:** MIT
- **Built by:** [Tapetown Studio](https://www.tapetownstudio.com/) (Aarhus, Denmark)

## Why Session Bag exists

Hard drives and unpowered SSDs silently flip bits over time, and flaky transfers can corrupt WAV payload bytes without changing file size or breaking the 44-byte RIFF header. Session Bag audits a recording or mixing folder against NARAS P&E Wing archival practices and writes four non-destructive plain-text RFC 8493 sidecars (`manifest-sha256.txt`, `bagit.txt`, `bag-info.txt`, and `SESSION_INFO.md`) without modifying or moving your audio files.

Months or years later, run `verify` (in the terminal or browser) to re-hash every file against `manifest-sha256.txt` and catch single-byte bit-rot, missing stems, or untracked additions.

## CLI Usage

```sh
# Not on npm: clone it and run it with Node.js 18+
git clone https://github.com/Tapetown-Audio/session-bag.git

# 1. Audit NARAS archival hygiene and preview SESSION_INFO.md (writes nothing)
node session-bag/packages/core/bin/session-bag.mjs check ./MySong_Session \
  --artist "North Coast Quartet" \
  --project "Harbor Tapes" \
  --engineer "Rasmus Bredvig" \
  --studio "Tapetown Studio" \
  --bpm 122

# 2. Hash every file with streaming SHA-256 and write BagIt + SESSION_INFO.md sidecars
node session-bag/packages/core/bin/session-bag.mjs seal ./MySong_Session \
  --artist "North Coast Quartet" \
  --project "Harbor Tapes" \
  --engineer "Rasmus Bredvig" \
  --studio "Tapetown Studio"

# 3. Verify integrity on an archive drive (exits 0 if all intact, 1 on corruption/missing/untracked)
node session-bag/packages/core/bin/session-bag.mjs verify ./MySong_Session
```

The payload stays where it is, so `verify` is what checks a session sealed in place. For a bag that other BagIt tools and `shasum -a 256 -c manifest-sha256.txt` accept, move the session contents into a folder called `data` next to the four files ([RFC 8493, section 2.1.2](https://www.rfc-editor.org/rfc/rfc8493)). `verify` reads both layouts.

Add `--json` to any command for machine-readable output, `--dry-run` on `seal`, or `--allow-untracked` on `verify`.

## Programmatic API

### Node.js (streaming filesystem runner)

```js
import { checkDirectory, sealDirectory, verifyDirectory } from "@tapetown-audio/session-bag";

const sealed = await sealDirectory("./MySong_Session", {
  metadata: {
    artist: "North Coast Quartet",
    project: "Harbor Tapes",
    engineer: "Rasmus Bredvig",
    studio: "Tapetown Studio",
  },
});

const verified = await verifyDirectory("./MySong_Session");
console.log(verified.ok, verified.summary);
```

### Browser / Universal ESM (zero `node:*` imports)

```js
import {
  parseAudioHeader,
  sha256Hex,
  auditSessionHygiene,
  createBagFiles,
  verifyBagEntries,
} from "@tapetown-audio/session-bag/browser";
```

## NARAS P&E Wing Hygiene Checks

1. **Consolidated Audio Stems / Multitracks:** Flags DAW project folders lacking zero-start lossless WAV/AIFF/FLAC audio.
2. **Stereo Reference / Final Mix:** Checks for a printed stereo reference or final mix alongside stems.
3. **Lossless Audio Format (WAV / AIFF):** Catches lossy-only archives, corrupted WAV/AIFF headers, and 16-bit-only multitracks.
4. **Sample Rate & Zero-Start Length Parity:** Flags mixed sample rates and stems differing by more than 5% from median duration.
5. **DAW Cache & OS Junk Files:** Surfaces `.DS_Store`, `WaveCache.wfm`, `.reapeaks`, `Fade Files/`, `Backup/`, and `.asd` clutter.
6. **Cross-Platform Filename Portability:** Flags Windows/exFAT forbidden characters (`< > : " | ? *`), starting/trailing dots or spaces, paths over 180 characters, and non-ASCII filenames.

## Repository Structure

```text
packages/core/
  bin/session-bag.mjs       # Zero-dependency CLI
  src/index.js              # Browser & universal ESM entry (Web Crypto SubtleCrypto)
  src/node.js               # Node.js entry (re-exports universal + streaming fs helpers)
  src/fs.js                 # Streaming node:crypto + filesystem directory walker
  src/bagit.js              # RFC 8493 BagIt v1.0 generator, parser, and verifier
  src/hygiene.js            # NARAS P&E Wing hygiene auditor + SESSION_INFO.md builder
  src/wav.js                # WAV (RIFF/RF64/BWF/WAVE_FORMAT_EXTENSIBLE) & AIFF header parser
  src/hash.js               # SubtleCrypto SHA-256 with pure-JS FIPS 180-4 fallback
  test/session-bag.test.js  # Node test suite (unit + CLI end-to-end)
site/
  build.mjs                 # Syncs browser-safe core ESM modules to site/public/core/
  wrangler.jsonc            # Asset-only Cloudflare Worker config (archive.tapetownstudio.com)
  public/                   # Static monochrome web app, self-hosted fonts, llms.txt, sitemap.xml
```

## Development

```sh
npm test       # Run all unit and CLI tests
npm run build  # Sync browser-safe ESM modules into site/public/core/
npm run dev    # Build and serve site/public locally at http://127.0.0.1:8792
```

## About Tapetown Studio

Built by [Tapetown Studio](https://www.tapetownstudio.com/): mix studio in central Aarhus (open and operating), recording studio on Djursland, and [The Reserve](https://thereserve.dk/) at Friland on Djursland inside Mols Bjerge National Park (about 30 minutes from Aarhus, under 10 minutes from Aarhus Airport), opening in 2027.

- [Rasmus Bredvig](https://www.tapetownstudio.com/rasmus-bredvig): producer and mixing engineer ([ORCID](https://orcid.org/0009-0009-3449-3097))
- [Gustav Scheel](https://www.tapetownstudio.com/gustav-scheel): mixing and mastering engineer ([gustavscheel.com](https://www.gustavscheel.com/))
