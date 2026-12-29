#!/usr/bin/env node
// Regenerates src/generated/registry/, the typed client for the registry
// contract, from the contract's wasm. Build the contract first:
//
//   stellar contract build
//   npm run generate -w @manifest/sdk
//
// The Stellar SDK's own generator (`stellar-js generate`) writes a whole npm
// package. We keep its three source files and fit them to this package:
// relative imports end in .ts, and imports used only as types are marked
// `import type`, which verbatimModuleSyntax requires (otherwise bundlers keep
// them, and Node fails to import a name that exists only as a type). Each edit
// must match exactly once, so a change in the SDK's template fails here
// instead of slipping through.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const wasm = resolve(
  root,
  process.argv[2] ?? "target/wasm32v1-none/release/manifest_registry.wasm",
);
const outputDir = resolve(here, "../src/generated/registry");
const generator = resolve(root, "node_modules/.bin/stellar-js");

const edits = {
  "index.ts": [
    [`export { Client } from "./client.js";`, `export { Client } from "./client.ts";`],
    [`export * from "./types.js";`, `export * from "./types.ts";`],
  ],
  "types.ts": [
    // Address is imported but never used.
    [`import {Address} from '@stellar/stellar-sdk';\n`, ""],
  ],
  "client.ts": [
    [
      `import {Error, Vasp, TransferRecord, ContractEvent} from './types.js';`,
      `import type {Error, Vasp, TransferRecord, ContractEvent} from './types.ts';`,
    ],
    [
      `import {Result, Spec, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef} from '@stellar/stellar-sdk/contract';`,
      `import {Spec, Client as ContractClient} from '@stellar/stellar-sdk/contract';
import type {Result, AssembledTransaction, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef} from '@stellar/stellar-sdk/contract';`,
    ],
    [
      `import {Address, xdr} from '@stellar/stellar-sdk';`,
      `import type {Address, xdr} from '@stellar/stellar-sdk';`,
    ],
    // A constructor parameter property is TypeScript-only syntax that Node
    // can't strip, so scripts run with plain `node` couldn't import the
    // client. The base Client already keeps `options` as a readonly field.
    [
      `constructor(public readonly options: ContractClientOptions) {`,
      `constructor(options: ContractClientOptions) {`,
    ],
  ],
};

if (!existsSync(wasm)) {
  fail(`No wasm at ${relative(root, wasm)}. Run \`stellar contract build\` first.`);
}
if (!existsSync(generator)) {
  fail("The Stellar SDK's generator isn't installed. Run `npm install` first.");
}

const sdkVersion = JSON.parse(
  readFileSync(resolve(root, "node_modules/@stellar/stellar-sdk/package.json"), "utf8"),
).version;
const header = `// Generated from the registry contract's wasm by \`stellar-js generate\`
// (@stellar/stellar-sdk ${sdkVersion}), then fitted to this package by
// scripts/generate-registry-client.mjs. Don't edit it by hand: change the
// contract, rebuild it, and run \`npm run generate -w @manifest/sdk\`.

`;

const workDir = mkdtempSync(join(tmpdir(), "manifest-registry-client-"));
try {
  const generated = join(workDir, "registry-client");
  execFileSync(
    generator,
    [
      "generate",
      "--wasm",
      wasm,
      "--output-dir",
      generated,
      "--contract-name",
      "manifest-registry",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  mkdirSync(outputDir, { recursive: true });
  for (const [file, fileEdits] of Object.entries(edits)) {
    let code = readFileSync(join(generated, "src", file), "utf8");
    for (const [from, to] of fileEdits) code = replaceOnce(file, code, from, to);
    writeFileSync(join(outputDir, file), header + code.trimEnd() + "\n");
  }
  console.log(`Wrote ${relative(root, outputDir)}/ from ${relative(root, wasm)}`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

function replaceOnce(file, text, from, to) {
  const at = text.indexOf(from);
  if (at === -1 || text.indexOf(from, at + 1) !== -1) {
    fail(`Expected exactly one match in the generated ${file} for:\n${from}`);
  }
  return text.slice(0, at) + to + text.slice(at + from.length);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
