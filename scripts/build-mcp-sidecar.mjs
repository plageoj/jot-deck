#!/usr/bin/env node
// Build the jot-deck-mcp bridge and stage it as a Tauri sidecar (externalBin).
//
// Tauri's `externalBin` expects each binary to exist with a target-triple
// suffix (e.g. jot-deck-mcp-x86_64-unknown-linux-gnu). This script compiles the
// `jot-deck-mcp` workspace member and copies the result into
// packages/app/src-tauri/binaries/ with the correct suffix so the bundler picks
// it up, once under each release channel's sidecar name (SIDECAR_NAMES below).
// Run automatically from tauri.conf.json's beforeBuildCommand (release)
// and beforeDevCommand (`--debug`, so `tauri dev` reuses the debug dependency
// artifacts instead of compiling every dependency a second time in release).
//
// Output location: read from `cargo metadata` so CARGO_TARGET_DIR and
// build.target-dir overrides are honored.
//
// Target triple: uses TAURI_ENV_TARGET_TRIPLE when Tauri provides it (including
// cross-compiles), otherwise the host triple from `rustc -vV`.

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const destDir = join(repoRoot, "packages", "app", "src-tauri", "binaries");
const debug = process.argv.includes("--debug");
const profileDir = debug ? "debug" : "release";

function targetDirectory() {
  const out = execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out).target_directory;
}

function hostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = out.match(/^host:\s*(.+)$/m);
  if (!match) throw new Error("Could not determine host target triple from rustc -vV");
  return match[1].trim();
}

function buildForTriple(triple) {
  // Build. Pass --target only when a specific triple is requested so a plain host
  // build lands in <target-dir>/<profile> (no triple subdir).
  const cargoArgs = ["build", "-p", "jot-deck-mcp"];
  if (!debug) cargoArgs.push("--release");
  if (triple) {
    cargoArgs.push("--target", triple);
  }
  console.log(`[sidecar] cargo ${cargoArgs.join(" ")}`);
  execFileSync("cargo", cargoArgs, { cwd: repoRoot, stdio: "inherit" });

  const builtDir = triple
    ? join(targetDir, triple, profileDir)
    : join(targetDir, profileDir);
  return join(builtDir, `jot-deck-mcp${exeSuffix}`);
}

// One name per release channel, matching bundle.externalBin in tauri.conf.json
// (Production) and tauri.conf.preview.json (Preview). The channels install side
// by side, so their sidecars need distinct file names (e.g. both land in
// /usr/bin on Linux). The script can't tell which config the build merges, so
// it stages the same binary under both names.
const SIDECAR_NAMES = ["jot-deck-mcp", "jot-deck-preview-mcp"];

// Copy one built binary into the staging dir under every channel's sidecar
// name. externalBin requires the sidecar to be executable; copyFileSync output
// inherits the process umask, so restore the executable bit on Unix targets.
function stage(builtBin, stageTriple) {
  for (const name of SIDECAR_NAMES) {
    const dest = join(destDir, `${name}-${stageTriple}${exeSuffix}`);
    copyFileSync(builtBin, dest);
    if (!isWindows) chmodSync(dest, 0o755);
    console.log(`[sidecar] staged ${dest}`);
  }
}

const requestedTriple = process.env.TAURI_ENV_TARGET_TRIPLE;
const triple = requestedTriple || hostTriple();
const isWindows = triple.includes("windows");
const exeSuffix = isWindows ? ".exe" : "";
const targetDir = targetDirectory();

mkdirSync(destDir, { recursive: true });

if (triple === "universal-apple-darwin") {
  // Not a real rustc/cargo target. Tauri's universal macOS build compiles the
  // app twice, once per real arch, and each of those two cargo invocations'
  // tauri-build script asks for the sidecar under ITS OWN `TARGET` env var —
  // so stage both real-triple binaries for that. Afterwards the (single)
  // bundling pass copies external binaries using the literal
  // "universal-apple-darwin" triple, so also stage a lipo'd combination
  // under that name for the bundler to find.
  const arches = ["x86_64-apple-darwin", "aarch64-apple-darwin"];
  const builtBins = arches.map((arch) => {
    const builtBin = buildForTriple(arch);
    stage(builtBin, arch);
    return builtBin;
  });
  const universalBin = join(targetDir, "universal-apple-darwin-jot-deck-mcp");
  console.log(`[sidecar] lipo -create ${builtBins.join(" ")} -output ${universalBin}`);
  execFileSync("lipo", ["-create", ...builtBins, "-output", universalBin]);
  stage(universalBin, triple);
} else {
  stage(buildForTriple(requestedTriple), triple);
}
