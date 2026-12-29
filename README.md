# Manifest

An open Travel Rule kit for Stellar. Manifest lets an exchange check, with one signature, that a customer controls a self-hosted wallet. It also lets two exchanges pass the sender's and receiver's details to each other while only a salted hash goes on-chain.

**Live site:** https://manifest-seven-zeta.vercel.app

Built for Stellar Hacks: Full Orbit. Everything runs on Stellar testnet, with demo money and made-up people.

## Try it in 2 minutes

1. Open the [guided demo](https://manifest-seven-zeta.vercel.app/demo) and press **Run the guided demo**. You need no wallet: demo accounts sign. Ten steps run both stories on testnet, five of them transactions, in about a minute, and each step links its transaction on Stellar Expert.
2. At the end, open either timeline and press **Re-check against Stellar**. Your browser asks Stellar's public RPC and Horizon directly, not this app, and checks each step: the proof, the record's hash, the decision, and the payment's memo, amount and order.
3. Open the [registry page](https://manifest-seven-zeta.vercel.app/registry). It reads the contract live: both exchanges, their accounts, and whether the code the contract runs is the build CI attested. Paste any address to see which exchange holds it.
4. To prove a wallet of your own, open [Ana's page](https://manifest-seven-zeta.vercel.app/ana) and choose your wallet (Freighter, xBull, Albedo or another that Stellar Wallets Kit supports, on testnet).

## The problem

- **Even this hackathon checks by hand.** Its rules pay prizes "only to a Stellar account the verified payee controls", and the organizer may "send a small test payment first". That's an ownership check, done by hand.
- **The law asks exchanges to check.** Under the EU's Transfer of Funds Regulation, a transfer above €1,000 to a self-hosted wallet needs proof that the customer owns or controls it, and signing a message with the wallet is one accepted method ([Notabene on the EU rules](https://notabene.id/post/a-deep-dive-into-self-hosted-wallet-transaction-requirements-under-the-eu-tfr)). In Brazil, central bank Resolution 520 took effect on 2 February 2026 and phases in the Travel Rule, cross-border from 2 February 2027; Resolution 521 requires providers to identify who owns a self-hosted wallet ([Notabene on Brazil](https://notabene.id/post/brazils-central-bank-regulates-virtual-asset-service-providers-what-bcb-resolutions-mean-for-crypto-compliance)).
- **Stellar has no standard for it.** No SEP covers the Travel Rule ([SEP index](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/README.md)). Circle's Travel Rule API lists Stellar, but for its EU and Singapore entities "the risk layer denies these recipients today" when the wallet is self-hosted ([Circle's docs](https://developers.circle.com/circle-mint/references/travel-rule-compliance)).

## How it works

```text
The chain holds proofs and hashes; personal data moves only between exchanges

     Ana                   Exchange A             Registry contract            Exchange B
  customer,               Spain, sends               on Stellar             Brazil, receives
 own wallet
      |                         |                         |                         |
 [ Story 1: withdrawal to Ana's own wallet ]              |                         |
      | 1. withdraw €1,500      |                         |                         |
      |------------------------>|                         |                         |
      | 2. challenge (nonce)    |                         |                         |
      |<------------------------|                         |                         |
      | 3. signs in her wallet  |                         |                         |
      |------------------------>|                         |                         |
      |                         | 4. prove_control        |                         |
      |                         |========================>|                         |
      | 5. payment, memo = ID   |                         |                         |
      |<------------------------|                         |                         |
      |                         |                         |                         |
 [ Story 2: exchange to exchange, Spain to Brazil ]       |                         |
      |                         | 6. finds B's endpoint   |                         |
      |                         |..................................................>|
      |                         | 7. sealed record        |                         |
      |                         |-------------------------------------------------->|
      |                         | 8. commit(salted hash)  |                         |
      |                         |========================>|                         |
      |                         |                         | 9. hash matches: accept |
      |                         |                         |<========================|
      |                         | 10. payment, memo = ID  |                         |
      |                         |-------------------------------------------------->|
      |                         |                         |                         |
===>  registry call, recorded on Stellar (only proofs, salted hashes and decisions)
--->  message or payment          ...>  lookup in the registry or stellar.toml
```

### Story 1: a withdrawal to a self-hosted wallet

Ana withdraws €1,500 from Exchange A to a wallet she holds herself. The page at `/ana` runs it:

1. Exchange A asks the registry whether an exchange holds the address (`vasp_of`). None does, so it's a self-hosted wallet.
2. Above €1,000, Exchange A issues a challenge naming itself, the transfer ID, the wallet, the amount and an expiry 10 minutes away. Its nonce is the SHA-256 hash of the challenge as canonical JSON, so a signature fits that withdrawal and no other.
3. The wallet proves control in one of two ways:
   - **On Stellar**, the default: the wallet signs only an authorization entry for `prove_control(wallet, nonce)`, and Exchange A submits it and pays the fee. Anyone can then check `has_proof(wallet, nonce)` from the challenge alone.
   - **Signed message:** the wallet signs the challenge as SEP-53 text, and Exchange A checks it off-chain, for free.
4. Exchange A pays, with the transfer ID as the payment's memo ID.

Without a wallet, use Ana's demo wallet: the server holds its testnet key, and it signs only challenges the server issued for withdrawals to that wallet. With your own wallet, the payout is test XLM at a demo rate of €100 per XLM. A wallet that isn't on testnet yet can prove control with the signed message, and the payment creates its account.

### Story 2: a transfer between exchanges

Ana sends €2,000 to her brother Lucas, a customer of Exchange B in Brazil. Before Exchange A pays, Exchange B must have the Travel Rule record: who sends, who receives, through which exchanges, and how much. The consoles at `/exchange-a` and `/exchange-b` run it, one exchange each:

1. **Discovery.** Exchange A asks the registry who holds the destination account (`vasp_of` gives `exchange_b`), reads Exchange B's home domain (`get_vasp`), and fetches its `stellar.toml`. That file names Exchange B's Travel Rule endpoint, its encryption key and its accounts.
2. **The record.** Exchange A builds the record in a subset of IVMS101, the data model Travel Rule tools share, and checks it against the EU's rules. It draws a random 32-byte salt: the payload hash is SHA-256 of the salt and the record as canonical JSON.
3. **Sealed delivery.** Exchange A seals the record and salt with NaCl box (X25519 and XSalsa20-Poly1305) for Exchange B's key, and posts the envelope to Exchange B's endpoint. Exchange B opens it only if the sender's key is the one in Exchange A's own `stellar.toml`, recomputes the hash and answers with it.
4. **Commit.** Exchange A calls `commit(transfer_id, exchange_a, exchange_b, payload_hash)`. Only the hash goes on-chain.
5. **Decision.** Exchange B checks the record against `get_transfer` (the same hash, between the same exchanges), against Brazil's rules (such as a CPF for a beneficiary who lives in Brazil), and that the beneficiary is its customer. Then it calls `decide(transfer_id, accept)`.
6. **Payment.** Exchange A reads the decision from Stellar (`is_cleared`), not from Exchange B, and pays with the transfer ID as memo ID. Exchange B checks the payment on Stellar: the memo, the amount and asset, and that it comes from an account the registry links to Exchange A.

The people are made up and their ID numbers start with TEST; Exchange B refuses a record with any other ID. Both exchanges run in this one app, each with its own keys and its own `stellar.toml` under its path, such as `/exchange-b/.well-known/stellar.toml`. Their home domains in the registry are those paths, a demo shortcut: a real exchange publishes `stellar.toml` at the root of its own domain.

### Every transfer has a timeline

`/transfers/<id>` shows each step of a transfer: who took it, when, and its transaction. **Re-check against Stellar** then runs in the browser, against public RPC and Horizon. It reads each transaction itself, checks that it succeeded and that its hash matches, and decodes what it did:

- Story 1: the wallet is self-hosted (`vasp_of` names no exchange), the nonce recomputed from the challenge has a proof (`has_proof`), and the proof transaction called `prove_control` with that wallet and nonce. For a signed message, it checks the SEP-53 signature.
- Story 2: the destination belongs to the receiving exchange, whose home domain is in the registry; the salted hash recomputed from the record matches `get_transfer`; the commit transaction holds exactly the transfer ID, both exchange IDs and the hash, and none of the record's personal details; the decision came from an account linked to the receiving exchange; and the payment carries the transfer ID as memo, pays the right amount to that exchange from an account linked to the sender, and landed after the decision.

## Verify it yourself

Each claim, and how to check it without trusting this site or this README:

| Claim | How to check it |
|---|---|
| A wallet proves control with one signature, and the exchange pays the fee | Run the guided demo and open step 4's proof transaction: it calls `prove_control(wallet, nonce)`, Exchange A's account is its source and paid the fee, and the wallet signed only the authorization. The timeline's re-check recomputes the nonce from the challenge and asks `has_proof`. Library tests: [`packages/sdk/test/proofs.test.ts`](packages/sdk/test/proofs.test.ts) and [`sep53.test.ts`](packages/sdk/test/sep53.test.ts). |
| Smart accounts (C addresses), such as passkey wallets, can prove control too | Contract tests `smart_account_proves_control_with_its_own_check`, `smart_account_refuses_another_key` and `smart_account_signature_covers_only_its_nonce` in [`contracts/registry/src/test/proofs.rs`](contracts/registry/src/test/proofs.rs): a test account's own `__check_auth` decides. There's no smart-account proof on testnet yet. |
| No personal data goes on-chain | `commit` takes only a transfer ID, two exchange IDs and a 32-byte hash ([`contracts/registry/src/lib.rs`](contracts/registry/src/lib.rs)). Open any commit transaction on Stellar Expert to see its arguments. The timeline's re-check, and `npm run e2e`, search the commit transaction's bytes for every name, ID number, address and date in the record. |
| The hash on Stellar commits to the record that was sent | The timeline shows the record and its salt; the re-check recomputes SHA-256(salt and canonical JSON) and compares it with `get_transfer`. Tests: `lets B reject a record whose hash doesn't match Stellar, and A then won't pay` in [`apps/web/tests/transfer-routes.test.ts`](apps/web/tests/transfer-routes.test.ts). |
| Only the receiving exchange can accept, and only once | Contract tests `decide_needs_the_receiving_exchange` and `decide_happens_once` in [`contracts/registry/src/test/transfers.rs`](contracts/registry/src/test/transfers.rs). The re-check checks that the decision's source account is linked to the receiving exchange. |
| Exchange A pays only after Exchange B accepts | The re-check compares ledgers: the payment landed after the decision. A rejected transfer has no payment (the rejected row below). Test: `refuses to decide before the hash is on Stellar, and to pay before B accepts`. |
| Each payment is tied to its record | The payment's memo ID equals the transfer ID, on Stellar Expert and in the re-check. |
| The deployed code is this repository's code | The [registry page](https://manifest-seven-zeta.vercel.app/registry) compares the hash of the code the contract runs with CI's attested build. To check it yourself, see [On testnet](#on-testnet). |

## Run it locally

You need Node 22.18 or later (see `.nvmrc`). The contract also needs Rust through rustup, which installs the version pinned in `rust-toolchain.toml`, and Stellar CLI 30.1 or later. The app alone needs neither.

```bash
npm install
npm run setup            # about 30 s on testnet; writes apps/web/.env.local
npm run dev              # http://localhost:3000; the guided demo is at /demo
npm run e2e              # while the dev server runs: both stories over HTTP, on testnet (about 1 minute)
npm test                 # library and app tests
cargo test               # contract tests
stellar contract build   # builds target/wasm32v1-none/release/manifest_registry.wasm
npm run generate -w @manifest/sdk   # regenerates the registry's TypeScript client from that wasm
```

`npm run setup` makes five testnet accounts and funds them with Friendbot: the registry admin, Exchange A, Exchange B, the DEMOEUR issuer and Ana. It deploys a registry from the code already on testnet, registers both exchanges, and issues DEMOEUR, a demo euro. It prints public addresses and transaction links, never a secret key; the keys go to `apps/web/.env.local`, which git ignores ([.env.example](.env.example) lists them). Run it again to finish an interrupted setup or to refill Exchange A's DEMOEUR, or `npm run setup -- --fresh` to start over with new accounts and a new registry. If a testnet reset has removed the contract code, run `stellar contract build` first, and setup uploads it.

To host a copy, as the live site does on Vercel, give setup the host's home domains and its own settings file:

```bash
EXCHANGE_A_HOME_DOMAIN=your.domain/exchange-a EXCHANGE_B_HOME_DOMAIN=your.domain/exchange-b \
  npm run setup -- --settings=.env.live
```

Then add Upstash Redis (the Vercel Marketplace sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`), set the project's root folder to `apps/web`, and copy seven settings from `.env.live` to the host: `MANIFEST_REGISTRY_CONTRACT_ID`, `DEMOEUR_ISSUER`, `EXCHANGE_A_SECRET_KEY`, `EXCHANGE_B_SECRET_KEY`, `EXCHANGE_A_BOX_SECRET_KEY`, `EXCHANGE_B_BOX_SECRET_KEY` and `DEMO_ANA_SECRET_KEY`. The registry admin and DEMOEUR issuer keys stay with you.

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

Anyone can read `admin`, `get_vasp`, `vasp_of`, `has_proof`, `get_transfer` and `is_cleared`. Every change publishes an event (`vasp_registered`, `vasp_status_changed`, `account_linked`, `control_proved`, `transfer_committed`, `transfer_decided`) that tools decode from the contract's own spec. The registry admin can't act for an exchange: only an exchange's own admin can link its accounts, commit or decide.

### On testnet

| | |
|---|---|
| Contract | [`CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU`](https://stellar.expert/explorer/testnet/contract/CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU) |
| Code | Wasm hash `37daa3a658c00cbd95dede80afd64ca0d980787563c9b4e990ced9fc6aba4a62`, built by CI from commit [`3e119d9`](https://github.com/NueloSE/manifest/commit/3e119d9329fad4debd5bb17f49ec4a887b72c877) ([run](https://github.com/NueloSE/manifest/actions/runs/52417519587)) |
| Upload and deploy | [upload](https://stellar.expert/explorer/testnet/tx/d56699e61db33e2cd3aa40e0e66c4c59befd8e6f3618f9ac97cb7dea8ebfcc5e), [deploy](https://stellar.expert/explorer/testnet/tx/fcae83ec79900410efab8007c9cbf919ed4c71ae2435a88d38bd3ab0b90729f4) |
| First ownership proof | [transaction](https://stellar.expert/explorer/testnet/tx/45703cc2a498cc571729098b0845c60afd4a45afef1857cd227f4c583db21046): the wallet `GAZX7…D53L` signed only the authorization, and the exchange's account submitted it and paid the fee |

`npm run setup` deploys its own instance of this same code, by its hash, so each setup has its own registry admin. The live site runs on [`CAFIUHCQIVDHD55MVEG75LNNEXCHJAZFX3PYMC3CODFI3SM3QIN7FDNB`](https://stellar.expert/explorer/testnet/contract/CAFIUHCQIVDHD55MVEG75LNNEXCHJAZFX3PYMC3CODFI3SM3QIN7FDNB); its [registry page](https://manifest-seven-zeta.vercel.app/registry) checks that instance's code against CI's build.

Testnet runs the wasm that CI built, not a local build. To check that the deployed code is this repo's code:

```bash
stellar contract fetch --id CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU --network testnet --out-file deployed.wasm
shasum -a 256 deployed.wasm                                   # 37daa3a6…, the hash above
gh attestation verify deployed.wasm --repo NueloSE/manifest   # GitHub's signed record of the CI run that built it
```

The last command uses the GitHub CLI; the same records are on the repo's [attestations page](https://github.com/NueloSE/manifest/attestations). Each push to `main` attests its own build, so later commits that leave the contract alone are listed too: they built the same bytes. Every CI run also prints its build's hash under "Print the wasm hash". A build on macOS comes out slightly different, so a local Mac build won't match.

### Transactions from the last end-to-end run

`npm run e2e` runs both stories over HTTP against a running app, checks each step on Stellar, and saves the hashes to [docs/testnet-run.json](docs/testnet-run.json). The last run, on 29 Dec, was against the live site (`npm run e2e -- https://manifest-seven-zeta.vercel.app`):

| Story 1 | Proof | Payment, with the transfer ID as memo ID |
|---|---|---|
| Ana's demo wallet, proved on Stellar | [`f39ac75a…`](https://stellar.expert/explorer/testnet/tx/f39ac75a1cb6628f30841d7a13677e50f74404bfcb7f669639479885ed961cca) | [`5d67db1e…`](https://stellar.expert/explorer/testnet/tx/5d67db1eaa48eaf60b7069488d1fa45f0184ff1267d91a91ab634858477aca4f): 1,500 DEMOEUR |
| A new wallet funded by Friendbot, proved with a signed message | Off-chain | [`c5851372…`](https://stellar.expert/explorer/testnet/tx/c5851372e2012943d18dee8d3cd1196480b85ddf9f083648f1d44d9aacdf8b5a): 15 XLM |

| Story 2 | Commit (the salted hash) | Decision | Payment, with the transfer ID as memo ID |
|---|---|---|---|
| Ana to Lucas, €2,000, accepted | [`ec204fc8…`](https://stellar.expert/explorer/testnet/tx/ec204fc8aa531a124b978931f1acdf2bf1a300a9bae66ad6c3aa2076ade16733) | [`ed1cd3b2…`](https://stellar.expert/explorer/testnet/tx/ed1cd3b2d45ae0ef1e1d3e6edb2e2a93aeb3b1a76fe0bbe67e25081c0b42492e): accepted | [`928b9ded…`](https://stellar.expert/explorer/testnet/tx/928b9dedefab50c80d4b24ee18c3cd4287afc1d4f0fe7120800b8f0cee98860b): 2,000 DEMOEUR |
| Javier to Mariana, €750, rejected | [`6eb0bcd2…`](https://stellar.expert/explorer/testnet/tx/6eb0bcd265e4e06d9bd033e995c4105f9a363cd0f5fa3607d90a04fa19c7a7b4) | [`c93abeff…`](https://stellar.expert/explorer/testnet/tx/c93abeff946b686755cbcb6cae1f1c869262687fdebe1ef9c50d9c496464f7b4): rejected | None: Exchange A won't pay |

Each transfer's timeline on the live site shows its steps and re-checks them: [Ana's withdrawal](https://manifest-seven-zeta.vercel.app/transfers/7254043491532470357), [Ana to Lucas](https://manifest-seven-zeta.vercel.app/transfers/10556607212625603661) and [Javier to Mariana](https://manifest-seven-zeta.vercel.app/transfers/776280466859458645).

The run recomputes each committed hash from the record and its salt, and checks that the commit transaction, as stored on Stellar, holds none of the record's personal details or its amount.

## Tests and CI

| Part | Tests | What they cover |
|---|---|---|
| Contract | 30, `cargo test` | Who may call what, state changes, events, TTLs, and a smart account proving control through its own `__check_auth` |
| Library | 132, `npm test -w @manifest/sdk` | Challenges and nonces, SEP-53 and authorization-entry proofs, retrying sends after sequence clashes, records and their EU and Brazil rules, sealing, discovery |
| App | 109, `npm test -w @manifest/web` | The €1,000 threshold, both stories' routes with Stellar stood in, Exchange B's inbox refusing bad envelopes, timelines and the re-check's verdicts, the registry page's reads |
| End to end | `npm run e2e` | Both stories on testnet, each step checked on Stellar |

CI runs on every push: `cargo fmt`, `clippy` and the contract tests, then builds the wasm and attests it; lint, typecheck, tests and a production build for the library and app; a check that the TypeScript client matches the contract; and a gitleaks scan of the whole git history.

## Repo layout

```text
contracts/registry/   Soroban registry contract (Rust) and its tests
packages/sdk/         TypeScript library: challenges, ownership proofs, the registry's typed client, Travel Rule records, sealing and discovery
apps/web/             Next.js site and API routes: the guided demo, Ana's page, both exchange consoles, timelines and the registry page
scripts/              npm run setup (testnet accounts, registry, DEMOEUR) and npm run e2e (both stories over HTTP)
docs/                 The last end-to-end run's transaction hashes
.github/workflows/    CI: contract checks and build, library and app checks, secret scan
```

## Limits

- **Demo data only.** The people are made up, and Exchange B refuses any ID number that doesn't start with TEST. DEMOEUR is a testnet token with no value.
- **Not legal advice.** The record's fields follow our reading of the EU and Brazil rules; check them against the official texts before relying on them. A proof shows control of a wallet, not who the person is.
- **Demo key handling.** One server runs both exchanges and holds their testnet keys, and Ana's demo wallet key, in environment variables. A real exchange keeps its keys in its own key management, on its own servers.
- **One site, two exchanges.** Both home domains are paths on one site. A real exchange serves `stellar.toml` at the root of its own domain.
- **One registry admin.** A single key registers and suspends exchanges. A shared registry would need a multisig or governance in its place.
- **Records live with the exchanges.** Each copy of the app keeps its own: a file when run locally, Redis on the live site. A transfer made on one copy has no timeline on another.

## Roadmap

- A draft SEP for the `stellar.toml` fields (the Travel Rule endpoint and encryption key) and the ownership-proof format.
- A passkey smart wallet proving control on testnet; the contract already supports smart accounts.
- A token that refuses a transfer between registered exchanges until `is_cleared` is true.
- More country profiles than the EU's and Brazil's.
- Production key management, one deployment per exchange, and mainnet.

## Licence and credits

[MIT](LICENSE). Built with the [Stellar SDK](https://github.com/stellar/js-stellar-sdk), [soroban-sdk](https://github.com/stellar/rs-soroban-sdk), [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit), [TweetNaCl](https://github.com/dchest/tweetnacl-js) and [Next.js](https://nextjs.org).
