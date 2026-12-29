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
| Contract | [`CBGXRTMIQ5VNKOIRQWEZYXBB5MKJOH74W4AMJZGPYL6MBRIHRF7WB2PS`](https://stellar.expert/explorer/testnet/contract/CBGXRTMIQ5VNKOIRQWEZYXBB5MKJOH74W4AMJZGPYL6MBRIHRF7WB2PS) |
| Wasm hash | `3f4999cecf2d36a70f75e5651520666f8f1a00bff77f452fd3e0ef2379954eca` |
| Upload and deploy | [upload](https://stellar.expert/explorer/testnet/tx/f15470678fecab303d3b129191f1609d2fc6ecd099d5650bbb603790437c7d86), [deploy](https://stellar.expert/explorer/testnet/tx/b349f56f5d2a98779813d9e7707af7b9c7517665212f6c4a142c417fe32bde41) |
| First ownership proof | [transaction](https://stellar.expert/explorer/testnet/tx/b0a75bc3af8a8c69bf0cd41f624f68adb16a59dfc3a014b2ef2c148c11c6ef82): the wallet `GAZX7…D53L` signed only the authorization, and the exchange's account submitted it and paid the fee |

To check that the deployed code is this repo's code, compare the two hashes:

```bash
stellar contract fetch --id CBGXRTMIQ5VNKOIRQWEZYXBB5MKJOH74W4AMJZGPYL6MBRIHRF7WB2PS --network testnet --out-file deployed.wasm
shasum -a 256 deployed.wasm
stellar contract build && shasum -a 256 target/wasm32v1-none/release/manifest_registry.wasm
```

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
