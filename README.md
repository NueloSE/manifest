# Manifest

An open Travel Rule kit for Stellar. Manifest lets an exchange check, in one signature, that a customer controls a self-hosted wallet. It also lets two exchanges pass the required sender and receiver details to each other while only a salted hash goes on-chain.

**Live site:** https://manifest-seven-zeta.vercel.app (the wallet signing test is at [/spike](https://manifest-seven-zeta.vercel.app/spike)). Story 1 runs locally for now: see [Run it locally](#run-it-locally).

> **Status: work in progress for Stellar Hacks: Full Orbit.** Working today: the registry contract, live on testnet with 30 tests, including one where a smart account proves ownership through its own `__check_auth`; its typed TypeScript client; the library's ownership checks (SEP-53 signed messages, and Soroban authorization entries in both the classic and the Protocol 30 format); and story 1 end to end on testnet, in the browser and from a script. Story 2, the Travel Rule transfer between two exchanges, comes next.

## Story 1: a withdrawal to a self-hosted wallet

Ana withdraws €1,500 from Exchange A to a wallet she holds herself. Under the EU's Transfer of Funds Regulation, a withdrawal above €1,000 to a self-hosted wallet needs proof that the customer controls it. The page at `/ana` runs it:

1. Exchange A asks the registry whether an exchange owns the address (`vasp_of`). None does, so it's a self-hosted wallet.
2. Above €1,000, Exchange A issues a challenge naming itself, the transfer ID, the wallet, the amount and an expiry 10 minutes away. Its nonce is the SHA-256 hash of the challenge as canonical JSON, so a signature fits that withdrawal and no other.
3. The wallet proves control in one of two ways:
   - **On Stellar**, the default: the wallet signs only an authorization entry for `prove_control(wallet, nonce)`, and Exchange A submits it and pays the fee. Anyone can then check `has_proof(wallet, nonce)` from the challenge alone.
   - **Signed message:** the wallet signs the challenge as SEP-53 text, and Exchange A checks it off-chain, for free.
4. Exchange A pays, with the transfer ID as the payment's memo ID.

Without a wallet, use Ana's demo wallet: the server holds its testnet key, and it signs only challenges the server issued for withdrawals to that wallet. With your own wallet (Freighter, xBull, Albedo or another that Stellar Wallets Kit supports), the payout is test XLM at a demo rate of €100 per XLM. A wallet that isn't on testnet yet can prove control with the signed message, and the payment creates its account.

The last run of `npm run e2e`, on 29 Dec, is in [docs/testnet-run.json](docs/testnet-run.json):

| Path | Proof | Payment, with the transfer ID as memo ID |
|---|---|---|
| Ana's demo wallet, proved on Stellar | [`bb134b4f…`](https://stellar.expert/explorer/testnet/tx/bb134b4f0be46ec7416d2efe0a80d313647f9c5b333ec5e119d6aff9717b0300) | [`cc0b3bec…`](https://stellar.expert/explorer/testnet/tx/cc0b3beca53635c3477bb4f05a768ad980553fbe040c5d4472a85833101d38de): 1,500 DEMOEUR |
| A new wallet funded by Friendbot, proved with a signed message | Off-chain | [`26f9907f…`](https://stellar.expert/explorer/testnet/tx/26f9907f702485c141be48d7ce63fce95eaab790cb9f5bff43f1fc096232bb25): 15 XLM |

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

`npm run setup` deploys its own instance of this same code, by its hash, so each setup has its own registry admin. The demo runs on [`CD5MZ7RVSRNNS5E7OZXWAHQ6KBSFWCJZMHVIP5VUA2K4KEEJZBOMKEAC`](https://stellar.expert/explorer/testnet/contract/CD5MZ7RVSRNNS5E7OZXWAHQ6KBSFWCJZMHVIP5VUA2K4KEEJZBOMKEAC).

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
packages/sdk/         TypeScript library: challenges, ownership proofs and the registry's typed client; later records and discovery
apps/web/             Next.js site and API routes
scripts/              npm run setup (testnet accounts, registry, DEMOEUR) and npm run e2e (story 1 over HTTP)
docs/                 The last end-to-end run's transaction hashes
.github/workflows/    CI: contract checks and build, library and app checks, secret scan
```

## Run it locally

You need Node 22.18 or later (see `.nvmrc`). The contract also needs Rust through rustup, which installs the version pinned in `rust-toolchain.toml`, and Stellar CLI 30.1 or later. The app alone needs neither.

```bash
npm install
npm run setup            # about 30 s on testnet; writes apps/web/.env.local
npm run dev              # http://localhost:3000: story 1 at /ana, the wallet signing test at /spike
npm run e2e              # while the dev server runs: story 1 twice over HTTP, on testnet
npm test                 # library and API tests
cargo test               # contract tests
stellar contract build   # builds target/wasm32v1-none/release/manifest_registry.wasm
npm run generate -w @manifest/sdk   # regenerates the registry's TypeScript client from that wasm
```

`npm run setup` makes five testnet accounts and funds them with Friendbot: the registry admin, Exchange A, Exchange B, the DEMOEUR issuer and Ana. It deploys a registry from the code already on testnet, registers both exchanges, and issues DEMOEUR, a demo euro. It prints public addresses and transaction links, never a secret key; the keys go to `apps/web/.env.local`, which git ignores ([.env.example](.env.example) lists them). Run it again to finish an interrupted setup, or `npm run setup -- --fresh` to start over with new accounts and a new registry. If a testnet reset has removed the contract code, run `stellar contract build` first, and setup uploads it.

## Licence

[MIT](LICENSE)
