# Manifest

An open Travel Rule kit for Stellar. Manifest lets an exchange check, in one signature, that a customer controls a self-hosted wallet. It also lets two exchanges pass the required sender and receiver details to each other while only a salted hash goes on-chain.

**Live site:** https://manifest-seven-zeta.vercel.app (the wallet signing test is at [/spike](https://manifest-seven-zeta.vercel.app/spike))

> **Status: early work for Stellar Hacks: Full Orbit.** Working today: the TypeScript library's two ownership checks (SEP-53 signed messages and Soroban authorization entries, in both the classic and the Protocol 30 format), a wallet signing test page, and the first version of the registry contract. The registry's full interface and the guided demo come next.

## Repo layout

```text
contracts/registry/   Soroban registry contract (Rust) and its tests
packages/sdk/         TypeScript library: ownership proofs, and later records and discovery
apps/web/             Next.js site and API routes
.github/workflows/    CI: contract tests and build, library and app checks, secret scan
```

## Run it locally

You need Node 22 (see `.nvmrc`). The contract also needs Rust through rustup, which installs the version pinned in `rust-toolchain.toml`, and Stellar CLI 30.1 or later.

```bash
npm install
npm run dev              # http://localhost:3000, with the wallet signing test at /spike
npm test                 # library and API tests
cargo test               # contract tests
stellar contract build   # builds target/wasm32v1-none/release/manifest_registry.wasm
```

## Licence

[MIT](LICENSE)
