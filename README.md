# Manifest

An open Travel Rule kit for Stellar. Manifest lets an exchange check, in one signature, that a customer controls a self-hosted wallet. It also lets two exchanges pass the required sender and receiver details to each other while only a salted hash goes on-chain.

**Live site:** https://manifest-seven-zeta.vercel.app (the wallet signing test is at [/spike](https://manifest-seven-zeta.vercel.app/spike))

> **Status: work in progress for Stellar Hacks: Full Orbit.** Working today: the registry contract, live on testnet with 30 tests, including one where a smart account proves ownership through its own `__check_auth`; its typed TypeScript client; the library's two ownership checks (SEP-53 signed messages, and Soroban authorization entries in both the classic and the Protocol 30 format); and a wallet signing test page. The guided demo comes next.

## Registry contract

The registry keeps the public side of the Travel Rule: which exchanges exist, which wallets proved who controls them, and each transfer's salted hash and decision. Personal data never goes on-chain, not even encrypted.

| Function | Who must authorize | What it does |
|---|---|---|
| `register_vasp(id, admin, home_domain)` | Registry admin | Adds an exchange |
| `set_vasp_active(id, active)` | Registry admin | Suspends or reinstates an exchange |
| `add_account(vasp_id, account)` | The exchange's admin and the account | Links a deposit account, so an exchange can't claim someone else's wallet |
| `prove_control(owner, nonce)` | The owner | Records that the owner controls the wallet; a smart account's own `__check_auth` decides, so passkey wallets work too |
| `commit(transfer_id, from_vasp, to_vasp, payload_hash)` | The sending exchange | Stores the salted hash of the record it sent off-chain |
| `decide(transfer_id, accept)` | The receiving exchange | Accepts or rejects the transfer, once |

Anyone can read `admin`, `get_vasp`, `vasp_of`, `has_proof`, `get_transfer` and `is_cleared`. Every change publishes an event (`vasp_registered`, `vasp_status_changed`, `account_linked`, `control_proved`, `transfer_committed`, `transfer_decided`) that tools decode from the contract's own spec.

### On testnet

| | |
|---|---|
| Contract | [`CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU`](https://stellar.expert/explorer/testnet/contract/CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU) |
| Code | Wasm hash `37daa3a658c00cbd95dede80afd64ca0d980787563c9b4e990ced9fc6aba4a62`, built by CI from commit [`3e119d9`](https://github.com/NueloSE/manifest/commit/3e119d9329fad4debd5bb17f49ec4a887b72c877) ([run](https://github.com/NueloSE/manifest/actions/runs/52417519587)) |
| Upload and deploy | [upload](https://stellar.expert/explorer/testnet/tx/d56699e61db33e2cd3aa40e0e66c4c59befd8e6f3618f9ac97cb7dea8ebfcc5e), [deploy](https://stellar.expert/explorer/testnet/tx/fcae83ec79900410efab8007c9cbf919ed4c71ae2435a88d38bd3ab0b90729f4) |
| First ownership proof | [transaction](https://stellar.expert/explorer/testnet/tx/45703cc2a498cc571729098b0845c60afd4a45afef1857cd227f4c583db21046): the wallet `GAZX7…D53L` signed only the authorization, and the exchange's account submitted it and paid the fee |

Testnet runs the wasm that CI built, not a local build. To check that the deployed code is this repo's code:

```bash
stellar contract fetch --id CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU --network testnet --out-file deployed.wasm
shasum -a 256 deployed.wasm                                   # 37daa3a6…, the hash above
gh attestation verify deployed.wasm --repo NueloSE/manifest   # GitHub's signed record of the CI run that built it
```

The last command uses the GitHub CLI; the same records are on the repo's [attestations page](https://github.com/NueloSE/manifest/attestations). Each push to `main` attests its own build, so later commits that leave the contract alone are listed too: they built the same bytes. Every CI run also prints its build's hash under "Print the wasm hash". A build on macOS comes out slightly different, so a local Mac build won't match.

## Repo layout

```text
contracts/registry/   Soroban registry contract (Rust) and its tests
packages/sdk/         TypeScript library: ownership proofs and the registry's typed client; later records and discovery
apps/web/             Next.js site and API routes
.github/workflows/    CI: contract checks and build, library and app checks, secret scan
```

## Run it locally

You need Node 22 (see `.nvmrc`). The contract also needs Rust through rustup, which installs the version pinned in `rust-toolchain.toml`, and Stellar CLI 30.1 or later.

```bash
npm install
npm run dev              # http://localhost:3000, with the wallet signing test at /spike
npm test                 # library and API tests
cargo test               # contract tests
stellar contract build   # builds target/wasm32v1-none/release/manifest_registry.wasm
npm run generate -w @manifest/sdk   # regenerates the registry's TypeScript client from that wasm
```

## Licence

[MIT](LICENSE)
