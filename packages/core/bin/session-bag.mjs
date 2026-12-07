#!/usr/bin/env node
/**
 * session-bag CLI (@tapetown-audio/session-bag)
 * Commands:
 *   session-bag check <dir>   Audit NARAS archival hygiene + preview SESSION_INFO.md
 *   session-bag seal <dir>    Hash every file (SHA-256) and write BagIt + SESSION_INFO.md
 *   session-bag verify <dir>  Re-hash every file against manifest-sha256.txt (bit-rot check)
 */

import { checkDirectory, sealDirectory, verifyDirectory, formatBytes } from "../src/node.js";

const VERSION = "1.0.0";

function printHelp() {
  const text = `session-bag v${VERSION} (@tapetown-audio/session-bag)
NARAS P&E Wing archival hygiene auditor and RFC 8493 BagIt SHA-256 bit-rot verifier.

Usage:
  session-bag check <dir> [options]    Audit session archival readiness + preview SESSION_INFO.md
  session-bag seal <dir> [options]     Compute SHA-256 hashes and write BagIt + SESSION_INFO.md
  session-bag verify <dir> [options]   Verify every file against manifest-sha256.txt

Metadata options (for check and seal):
  --artist <name>       Artist or band name
  --project <title>     Album, EP, or song title
  --engineer <name>     Recording or mixing engineer
  --studio <name>       Studio or source organization
  --bpm <tempo>         Song tempo / BPM
  --id <identifier>     Catalog number or external identifier
  --notes <text>        Free-text archival notes

General options:
  --json                Output machine-readable JSON
  --allow-untracked     (verify) Do not fail on extra untracked files
  --dry-run             (seal) Compute hashes without writing files
  -h, --help            Show this help message
  -v, --version         Show version
`;
  process.stdout.write(text);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "-v" || arg === "--version") {
      flags.version = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--allow-untracked") {
      flags.allowUntracked = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (
      arg === "--artist" ||
      arg === "--project" ||
      arg === "--engineer" ||
      arg === "--studio" ||
      arg === "--bpm" ||
      arg === "--id" ||
      arg === "--notes"
    ) {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error(`Missing value for option ${arg}`);
      }
      flags[arg.slice(2)] = next;
      i++;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { command: positional[0], targetDir: positional[1], flags };
}

function buildMetadata(flags) {
  return {
    artist: flags.artist || "",
    project: flags.project || "",
    engineer: flags.engineer || "",
    studio: flags.studio || "",
    sourceOrganization: flags.studio || "",
    bpm: flags.bpm || "",
    externalIdentifier: flags.id || "",
    notes: flags.notes || "",
  };
}

function printHygiene(hygiene) {
  process.stdout.write(`Hygiene Status: ${hygiene.status} (${hygiene.counts.pass} pass, ${hygiene.counts.warn} warn, ${hygiene.counts.fail} fail)\n`);
  process.stdout.write(`Files Scanned:  ${hygiene.counts.totalFiles} (${formatBytes(hygiene.counts.totalBytes)})\n`);
  for (const check of hygiene.checks) {
    process.stdout.write(`  [${check.status.padEnd(4)}] ${check.title}: ${check.detail}\n`);
    if (check.items && check.items.length > 0 && check.status !== "PASS") {
      for (const item of check.items.slice(0, 8)) {
        process.stdout.write(`         - ${item}\n`);
      }
      if (check.items.length > 8) {
        process.stdout.write(`         - (+${check.items.length - 8} more)\n`);
      }
    }
  }
}

async function main() {
  const { command, targetDir, flags } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }
  if (flags.help || !command) {
    printHelp();
    process.exit(0);
  }
  if (!targetDir) {
    process.stderr.write(`Error: Missing target directory for "${command}".\n\n`);
    printHelp();
    process.exit(2);
  }

  if (command === "check") {
    const result = await checkDirectory(targetDir, { metadata: buildMetadata(flags) });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`SESSION-BAG CHECK: ${result.directory}\n`);
      printHygiene(result.hygiene);
      process.stdout.write("\n--- SESSION_INFO.md PREVIEW ---\n\n");
      process.stdout.write(result.sessionInfoPreview);
    }
    process.exit(result.hygiene.status === "FAIL" ? 1 : 0);
  }

  if (command === "seal") {
    const result = await sealDirectory(targetDir, {
      metadata: buildMetadata(flags),
      dryRun: Boolean(flags.dryRun),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`SESSION-BAG SEAL: ${result.directory}\n`);
      printHygiene(result.hygiene);
      process.stdout.write(`\nPayload-Oxum:   ${result.payloadOxum} (${result.payloadCount} files, ${formatBytes(result.payloadOctets)})\n`);
      if (flags.dryRun) {
        process.stdout.write("Dry run:        no files written.\n");
      } else {
        process.stdout.write(`Files Written:  ${result.filesWritten.join(", ")}\n`);
        process.stdout.write("Audio files were not modified or moved.\n");
      }
    }
    process.exit(0);
  }

  if (command === "verify") {
    const result = await verifyDirectory(targetDir, {
      allowUntracked: Boolean(flags.allowUntracked),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`SESSION-BAG VERIFY: ${result.directory}\n`);
      if (result.error) {
        process.stdout.write(`Status: FAIL (${result.error})\n`);
      } else {
        const s = result.summary;
        process.stdout.write(
          `Status: ${result.ok ? "PASS (ALL FILES INTACT)" : "FAIL (INTEGRITY ISSUES DETECTED)"}\n`
        );
        process.stdout.write(
          `Summary: ${s.passed}/${s.totalManifest} intact, ${s.corrupted} corrupted, ${s.missing} missing, ${s.untracked} untracked\n`
        );
        for (const item of result.corrupted) {
          process.stdout.write(`  [CORRUPTED] ${item.actualPath}\n`);
          process.stdout.write(`              expected: ${item.expectedSha256}\n`);
          process.stdout.write(`              actual:   ${item.actualSha256}\n`);
        }
        for (const item of result.missing) {
          process.stdout.write(`  [MISSING]   ${item.manifestPath}\n`);
        }
        for (const item of result.untracked) {
          process.stdout.write(`  [UNTRACKED] ${item.actualPath}\n`);
        }
        for (const err of result.parseErrors) {
          process.stdout.write(`  [PARSE ERR] line ${err.lineNumber}: ${err.reason}\n`);
        }
      }
    }
    process.exit(result.ok ? 0 : 1);
  }

  process.stderr.write(`Error: Unknown command "${command}". Expected check, seal, or verify.\n`);
  process.exit(2);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err?.message || String(err)}\n`);
  process.exit(1);
});
