# Manifest

An open Travel Rule kit for Stellar. Manifest lets an exchange check, with one signature, that a customer controls a self-hosted wallet. It also lets two exchanges pass the sender's and receiver's details to each other while only a salted hash goes on-chain. And anyone who pays out, such as a prize fund, can check a payee's wallet the same way before paying it.

**Live site:** https://manifest-seven-zeta.vercel.app

Built for Stellar Hacks: Full Orbit. Everything runs on Stellar testnet, with demo money and made-up people.

## Try it in 2 minutes

1. Open the [guided demo](https://manifest-seven-zeta.vercel.app/demo) and press **Run the guided demo**. You need no wallet: demo accounts sign. Ten steps run both stories on testnet, five of them transactions, in about a minute, and each step links its transaction on Stellar Expert.
2. At the end, open either timeline and press **Re-check against Stellar**. Your browser asks Stellar's public RPC and Horizon directly, not this app, and checks each step: the proof, the record's hash, the decision, and the payment: the transfer ID it carries, its amount and its order.
3. Open the [registry page](https://manifest-seven-zeta.vercel.app/registry). It reads the contract live: both exchanges, their accounts, and whether the code the contract runs is the build CI attested. Paste any address to see which exchange holds it.
4. To prove a wallet of your own, open [Ana's page](https://manifest-seven-zeta.vercel.app/ana) and choose your wallet (Freighter, xBull, Albedo or another that Stellar Wallets Kit supports, on testnet). Or choose **A passkey wallet**: your device makes a passkey with Touch ID, Face ID, Windows Hello or your phone, and that passkey alone controls a new smart wallet on testnet.
5. To check a wallet before a payout, as a prize fund would, open the [payouts page](https://manifest-seven-zeta.vercel.app/payouts). Make throwaway testnet wallets for both sides, or use your own wallet: the payee proves on Stellar or with a signed message, and the payer checks the proof from the request link alone, then pays. Paying the same request a second time brings a warning first.

## The problem

- **Even this hackathon checks by hand.** Its rules pay prizes "only to a Stellar account the verified payee controls", and the organizer may "send a small test payment first". That's an ownership check, done by hand. Manifest's [payout proofs](#story-3-a-payout-proof) do it with one signature.
- **The law asks exchanges to check.** Under the EU's Transfer of Funds Regulation, a transfer above €1,000 to a self-hosted wallet needs proof that the customer owns or controls it, and signing a message with the wallet is one accepted method ([Notabene on the EU rules](https://notabene.id/post/a-deep-dive-into-self-hosted-wallet-transaction-requirements-under-the-eu-tfr)). In Brazil, central bank Resolution 520 took effect on 2 February 2026 and phases in the Travel Rule, cross-border from 2 February 2027; Resolution 521 requires providers to identify who owns a self-hosted wallet ([Notabene on Brazil](https://notabene.id/post/brazils-central-bank-regulates-virtual-asset-service-providers-what-bcb-resolutions-mean-for-crypto-compliance)).
- **Stellar has no standard for it.** No SEP covers the Travel Rule ([SEP index](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/README.md)); this repo includes a [draft](docs/sep_travelrule.md). Circle's Travel Rule API lists Stellar, but for its EU and Singapore entities "the risk layer denies these recipients today" when the wallet is self-hosted ([Circle's docs](https://developers.circle.com/circle-mint/references/travel-rule-compliance)).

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
      |                         | 10. demo token pays,    |                         |
      |                         |     if is_cleared       |                         |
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

A **passkey wallet** is the third choice: a smart account (a C address) that one passkey controls. The page makes the passkey with WebAuthn and sends only its public key; Exchange A deploys the [passkey wallet contract](#passkey-wallet-contract) for that key and pays the fee, but gets no say over the wallet. The wallet proves control on Stellar only, since it has no key that could sign a message: the passkey signs the authorization's payload, and the network runs the wallet's own `__check_auth`, which checks the signature. Exchange A pays it in DEMOEUR through DEMOEUR's token contract. A contract call can't carry a memo, so the withdrawal's record is what ties that payment to it.

### Story 2: a transfer between exchanges

Ana sends €2,000 to her brother Lucas, a customer of Exchange B in Brazil. Before Exchange A pays, Exchange B must have the Travel Rule record: who sends, who receives, through which exchanges, and how much. The consoles at `/exchange-a` and `/exchange-b` run it, one exchange each:

1. **Discovery.** Exchange A asks the registry who holds the destination account (`vasp_of` gives `exchange_b`), reads Exchange B's home domain (`get_vasp`), and fetches its `stellar.toml`. That file names Exchange B's Travel Rule endpoint, its encryption key and its accounts.
2. **The record.** Exchange A builds the record in a subset of IVMS101, the data model Travel Rule tools share, and checks it against the EU's rules. It draws a random 32-byte salt: the payload hash is SHA-256 of the salt and the record as canonical JSON.
3. **Sealed delivery.** Exchange A seals the record and salt with NaCl box (X25519 and XSalsa20-Poly1305) for Exchange B's key, and posts the envelope to Exchange B's endpoint. Exchange B opens it only if the sender's key is the one in Exchange A's own `stellar.toml`, recomputes the hash and answers with it.
4. **Commit.** Exchange A calls `commit(transfer_id, exchange_a, exchange_b, payload_hash)`. Only the hash goes on-chain.
5. **Decision.** Exchange B checks the record against `get_transfer` (the same hash, between the same exchanges), against Brazil's rules (such as a CPF for a beneficiary who lives in Brazil), and that the beneficiary is its customer. Then it calls `decide(transfer_id, accept)`.
6. **Payment.** Exchange A reads the decision from Stellar (`is_cleared`), not from Exchange B, and pays in TREUR through the [demo token](#demo-token-contract). The token asks the registry again, on-chain: it pays one exchange from another only for a transfer that `get_transfer` shows as accepted between those two exchanges, and only once. A contract call can't carry a memo, so the payment names the transfer in its destination: Exchange B's account with the transfer ID as muxed ID (an M address). Exchange B checks the payment on Stellar: the transfer ID, the amount and asset, and that it comes from an account the registry links to Exchange A.

The people are made up and their ID numbers start with TEST; Exchange B refuses a record with any other ID. Both exchanges run in this one app, each with its own keys and its own `stellar.toml` under its path, such as `/exchange-b/.well-known/stellar.toml`. Their home domains in the registry are those paths, a demo shortcut: a real exchange publishes `stellar.toml` at the root of its own domain.

### Story 3: a payout proof

The same proof works for anyone who pays out, with no exchange and no registration. A prize fund, say, must pay 100 XLM to the wallet a winner gave it. The page at `/payouts` runs it in the browser, which talks to Stellar directly:

1. **The request.** The payer makes an ordinary challenge: its own ID where an exchange's would be, a random payout ID as the transfer ID, the payee's wallet, the amount in XLM and an expiry from an hour to seven days away. It holds no secret, so it travels as a link: base64url of its canonical JSON.
2. **The proof.** The payee opens the link and proves control with the wallet it names:
   - **On Stellar**, the default: the payee's account sends `prove_control(wallet, nonce)` itself and pays the fee, about 0.1 test XLM. The account's own signature on the transaction authorizes the call.
   - **Signed message:** the wallet signs the challenge as SEP-53 text, for free, and the payee sends the payer the link back with the signature in it.
3. **The check.** The payer recomputes the nonce from the link. For a proof on Stellar, it reads the registry's entry for that wallet and nonce, which holds the proof's ledger time, and checks that the proof landed before the request expired. For a signed message, it checks the signature against the wallet's public key.
4. **The payment.** The payer first looks on Horizon for a payment to the payee's wallet that already carries the payout ID, from any wallet. If it finds one, the page lists it and the button reads **Pay … again**, so a second payment is a choice, not a slip. The page looks again right before it sends. Then the payer pays in XLM, with the payout ID as memo ID. A wallet that isn't on testnet yet gets an account-opening payment of at least 1 XLM.

The library's `createPayoutRequest`, `checkPayoutProof`, `findEarlierPayouts` and `payoutOperation` ([`packages/sdk/src/payouts.ts`](packages/sdk/src/payouts.ts)) are all a payer needs. On the page, a **throwaway testnet wallet** lets one person play both sides: the browser makes the key, Friendbot funds it, and the key stays in that tab.

### Every transfer has a timeline

`/transfers/<id>` shows each step of a transfer: who took it, when, and its transaction. **Re-check against Stellar** then runs in the browser, against public RPC and Horizon. It reads each transaction itself, checks that it succeeded and that its hash matches, and decodes what it did:

- Story 1: the wallet is self-hosted (`vasp_of` names no exchange), the nonce recomputed from the challenge has a proof (`has_proof`), and the proof transaction called `prove_control` with that wallet and nonce. For a signed message, it checks the SEP-53 signature. For a passkey wallet, it checks that the wallet runs the passkey wallet's code, and that the payment called `transfer` on DEMOEUR's token contract, for the right amount, from Exchange A to the wallet.
- Story 2: the destination belongs to the receiving exchange, whose home domain is in the registry; the salted hash recomputed from the record matches `get_transfer`; the commit transaction holds exactly the transfer ID, both exchange IDs and the hash, and none of the record's personal details; the decision came from an account linked to the receiving exchange; and the payment called `transfer` on the demo token with the transfer ID as muxed ID, paid the right amount to that exchange from an account linked to the sender, and landed after the decision. It also asks the token's `paid(transfer_id)`, and checks that the token runs the demo token's code.

## Verify it yourself

Each claim, and how to check it without trusting this site or this README:

| Claim | How to check it |
|---|---|
| A wallet proves control with one signature, and the exchange pays the fee | Run the guided demo and open step 4's proof transaction: it calls `prove_control(wallet, nonce)`, Exchange A's account is its source and paid the fee, and the wallet signed only the authorization. The timeline's re-check recomputes the nonce from the challenge and asks `has_proof`. Library tests: [`packages/sdk/test/proofs.test.ts`](packages/sdk/test/proofs.test.ts) and [`sep53.test.ts`](packages/sdk/test/sep53.test.ts). |
| A passkey wallet (a smart account, a C address) proves control with its own check | `npm run e2e` makes a passkey and gets its wallet; on testnet, the wallet's contract refuses a signature from another passkey, then accepts its own. Open the passkey row's proof transaction below: Exchange A's account is its source, and the authorization is the wallet's, which the network checked by calling the wallet's `__check_auth`. Contract tests in [`contracts/passkey-wallet/src/test.rs`](contracts/passkey-wallet/src/test.rs), such as `the_wallet_proves_control_in_the_registry`, `the_registry_refuses_another_passkey` and `a_proof_signature_covers_only_its_nonce`. |
| No personal data goes on-chain | `commit` takes only a transfer ID, two exchange IDs and a 32-byte hash ([`contracts/registry/src/lib.rs`](contracts/registry/src/lib.rs)). Open any commit transaction on Stellar Expert to see its arguments. The timeline's re-check, and `npm run e2e`, search the commit transaction's bytes for every name, ID number, address and date in the record. |
| The hash on Stellar commits to the record that was sent | The timeline shows the record and its salt; the re-check recomputes SHA-256(salt and canonical JSON) and compares it with `get_transfer`. Tests: `lets B reject a record whose hash doesn't match Stellar, and A then won't pay` in [`apps/web/tests/transfer-routes.test.ts`](apps/web/tests/transfer-routes.test.ts). |
| Only the receiving exchange can accept, and only once | Contract tests `decide_needs_the_receiving_exchange` and `decide_happens_once` in [`contracts/registry/src/test/transfers.rs`](contracts/registry/src/test/transfers.rs). The re-check checks that the decision's source account is linked to the receiving exchange. |
| Exchange A pays only after Exchange B accepts | The demo token enforces it on-chain: it won't pay one exchange from another for a transfer the registry doesn't show as accepted. `npm run e2e` simulates that payment before the decision and after a rejection, and the token refuses both (`NotCleared`). The re-check compares ledgers: the payment landed after the decision. Contract tests `refuses_a_transfer_the_registry_doesnt_show_as_accepted` and `refuses_a_transfer_between_other_exchanges` in [`contracts/demo-token/src/test.rs`](contracts/demo-token/src/test.rs). |
| Each payment is tied to its record | A payment between exchanges names the transfer ID as the muxed ID of its destination, and the token pays each transfer ID once: `npm run e2e` tries a second payment (`AlreadyPaid`) and one that names no transfer (`NoTransferId`), and the token refuses both. A withdrawal's payment carries the transfer ID as memo ID; one to a passkey wallet is a token contract call, which can't carry a memo, so the re-check matches its recipient, amount and sender instead. Contract test: `pays_an_accepted_transfer_once`. |
| Anyone can check a payout proof from the request alone | On the [payouts page](https://manifest-seven-zeta.vercel.app/payouts), make a request, prove it on Stellar, then open the request link in a private window and press **Check the proof**: the browser finds the proof in the registry, with no key and no session. `npm run e2e` (story 3) checks the same on testnet: no proof before, a proof sent from the payee's own account, the proof not counting for another request, a stranger's signed message refused, and the payout's memo ID. Library tests: [`packages/sdk/test/payouts.test.ts`](packages/sdk/test/payouts.test.ts). |
| A payer doesn't pay a payout twice by mistake | On the [payouts page](https://manifest-seven-zeta.vercel.app/payouts), pay a request, then open its link again and press **Check the proof**: the page lists the payment and the button reads **Pay … again**. Open the link in a second tab and pay there first: the first tab's **Pay** looks again, stops and shows that payment. `npm run e2e` (story 3) checks on testnet that the search finds nothing before the payment, finds that payment after it, finds the payment that opened an account, and finds nothing for another payout to the same wallet. Library tests: `finding earlier payments of a payout` in [`packages/sdk/test/payouts.test.ts`](packages/sdk/test/payouts.test.ts). |
| The deployed code is this repository's code | The [registry page](https://manifest-seven-zeta.vercel.app/registry) compares the hash of the code the contract runs with CI's attested build. The re-check does the same for a passkey wallet, and for the demo token that paid a transfer. To check it yourself, see [On testnet](#on-testnet), [the passkey wallet's code](#the-passkey-wallet-on-testnet) and [the demo token's](#the-demo-token-on-testnet). |

## Run it locally

You need Node 22.18 or later (see `.nvmrc`). The contracts also need Rust through rustup, which installs the version pinned in `rust-toolchain.toml`, and Stellar CLI 30.1 or later. The app alone needs neither.

```bash
npm install
npm run setup            # about 30 s on testnet; writes apps/web/.env.local
npm run dev              # http://localhost:3000; the guided demo is at /demo
npm run e2e              # while the dev server runs: the three stories, on testnet (about 1 minute)
npm test                 # library and app tests
cargo test               # contract tests
stellar contract build   # builds the three contracts' wasm into target/wasm32v1-none/release/
npm run generate -w @manifest/sdk   # regenerates the registry's TypeScript client from its wasm
```

`npm run setup` makes five testnet accounts and funds them with Friendbot: the registry admin, Exchange A, Exchange B, the DEMOEUR issuer and Ana. It deploys a registry from the code already on testnet, registers both exchanges, issues DEMOEUR, a demo euro, and deploys DEMOEUR's token contract, through which passkey wallets are paid. Passkey wallets deploy from the code already on testnet too. Last, it deploys this registry's demo token, which pays between exchanges, and mints 100,000,000 TREUR for Exchange A. It prints public addresses and transaction links, never a secret key; the keys go to `apps/web/.env.local`, which git ignores ([.env.example](.env.example) lists them). Run it again to finish an interrupted setup or to refill Exchange A's DEMOEUR and TREUR, or `npm run setup -- --fresh` to start over with new accounts and a new registry. If a testnet reset has removed the contract code, run `stellar contract build` first, and setup uploads it.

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

The last command uses the GitHub CLI; the same records are on the repo's [attestations page](https://github.com/NueloSE/manifest/attestations). Each push to `main` attests its own build, so later commits that leave the contract alone are listed too: they built the same bytes. Every CI run also prints its builds' hashes under "Print the wasm hashes". A build on macOS comes out slightly different, so a local Mac build won't match.

## Passkey wallet contract

A smart account is a contract that holds funds and decides for itself what counts as its signature. The passkey wallet, in [`contracts/passkey-wallet`](contracts/passkey-wallet/src/lib.rs), stores one passkey's P-256 public key. When the network asks it to approve an authorization, its `__check_auth` checks three things:

- The WebAuthn client data starts with `{"type":"webauthn.get","challenge":"…"`, and the challenge is the authorization's payload in base64url. So the passkey's signature covers that authorization and nothing else.
- The authenticator data has the user-present flag.
- `secp256r1_verify` accepts the signature over the authenticator data and the client data's SHA-256, in the low-S form the network requires.

| Function | What it does |
|---|---|
| `__constructor(public_key)` | Stores the passkey's public key (65 bytes, uncompressed) when the wallet is deployed |
| `public_key()` | Returns that key |
| `__check_auth(payload, signature, contexts)` | Called by the network, never directly: approves an authorization that the passkey signed |

The app deploys each wallet from Exchange A's account, with SHA-256 of the public key as salt, so a passkey always gets the same address. Nothing in the wallet names Exchange A: it can't sign for the wallet or move its funds.

### The passkey wallet on testnet

| | |
|---|---|
| Code | Wasm hash `10f30760875b706d801a28d00e1925740c43a0f1be5ded034900b317f371b6f6`, built by CI from commit [`157dd9f`](https://github.com/NueloSE/manifest/commit/157dd9fc8f6ef026b7f53b2154f9881b9eb769c8) ([run](https://github.com/NueloSE/manifest/actions/runs/52547846752)) |
| Upload | [transaction](https://stellar.expert/explorer/testnet/tx/f180b7078d2df223158e66162f728bfce1f01e61ef50c11f6a5e4c171fcbe946) |
| A wallet | [`CDGKN…WSU3`](https://stellar.expert/explorer/testnet/contract/CDGKNN6YMYJ7OY3H5OLZPMEVKUHNR6UQDEKBLMLUGYMFJLA5V6RVWSU3), deployed by the last end-to-end run ([`0ef945f2…`](https://stellar.expert/explorer/testnet/tx/0ef945f2b9abaa1c64f7b2ef16519e7e3899af45b3c7a10cf50e19a37332cf59)), which then proved control with it |

Every passkey wallet the app deploys runs this code, and a passkey withdrawal's re-check compares the wallet's code with this hash. To check the code against CI's build:

```bash
stellar contract fetch --wasm-hash 10f30760875b706d801a28d00e1925740c43a0f1be5ded034900b317f371b6f6 --network testnet --out-file passkey-wallet.wasm
shasum -a 256 passkey-wallet.wasm                                   # the hash above
gh attestation verify passkey-wallet.wasm --repo NueloSE/manifest   # GitHub's signed record of the CI run that built it
```

## Demo token contract

Exchange A pays Exchange B in TREUR, a demo euro whose contract, in [`contracts/demo-token`](contracts/demo-token/src/lib.rs), enforces the Travel Rule itself. It's a SEP-41 token, built with soroban-token-sdk, that reads the registry on each transfer:

- Between accounts the registry links to two different exchanges, `transfer` needs a transfer ID: the destination is a muxed address, the receiving exchange's account with the transfer ID as muxed ID. Without one, it refuses (`NoTransferId`).
- It pays only if `get_transfer` shows that transfer accepted, between those two exchanges in that direction (`NotCleared`, `WrongExchanges`).
- It pays each transfer ID once, and `paid(transfer_id)` tells anyone whether it has (`AlreadyPaid`).
- A payment to or from an account no exchange has linked, or between one exchange's own accounts, goes through as with any token. `transfer_from` can't pay between exchanges, since it names no transfer.

| Function | Who must authorize | What it does |
|---|---|---|
| `__constructor(admin, registry, decimal, name, symbol)` | | Sets the admin, the registry it reads and the token's metadata when it's deployed |
| `mint(to, amount)` | The admin | Issues TREUR |
| `transfer(from, to, amount)` | `from` | Moves TREUR, after the check above; `to` may be a muxed address |
| `paid(transfer_id)` | Anyone | Whether the token paid that transfer from one exchange to another |
| `approve`, `transfer_from`, `burn`, `burn_from`, `balance`, `allowance`, `decimals`, `name`, `symbol` | As in SEP-41 | The rest of the standard token interface |

Its events are SEP-41's: a payment that names a transfer publishes `transfer` with the muxed ID, which Exchange A searches to find a payment whose answer it lost. Setup deploys one token per registry from the DEMOEUR issuer's account, with a salt derived from the registry's address, so the app finds its token from those two and needs no setting for it.

**Why a demo token, and not USDC?** A token's rules belong to its issuer: no contract can make USDC or EURC ask the registry before it pays. Paid in them, the rule holds only as well as the sending exchange's software, as with DEMOEUR here: Exchange A asks the registry first, and the re-check proves the order afterwards. TREUR is the one check an issuer would add to `transfer` so that the network enforces it. Two existing designs come close: a [SEP-8](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0008.md) regulated asset puts the check on the issuer's approval server, not on-chain; and the compliance hooks of [OpenZeppelin's ERC-3643 token for Stellar](https://github.com/OpenZeppelin/stellar-contracts/tree/main/packages/tokens/src/rwa) see the two wallets and the amount but no transfer ID, so they can't tie a payment to one accepted transfer. Testnet also has no euro to mint for demo amounts: Circle's faucet gives 20 USDC every 2 hours.

### The demo token on testnet

| | |
|---|---|
| Token | [`CD7OCDANFI7EANF6DOAYT2OF2DBFZA5F5QPXCJYOY6FOTFBNENXPCM2V`](https://stellar.expert/explorer/testnet/contract/CD7OCDANFI7EANF6DOAYT2OF2DBFZA5F5QPXCJYOY6FOTFBNENXPCM2V), the live site's token; it reads the live site's registry, `CAFIUHCQ…FDNB` |
| Code | Wasm hash `0d68eacddd09d279bd55bc7abb74d2ea41a0d1272049c3561f27878cf32b8150`, built by CI from commit [`09d30f2`](https://github.com/NueloSE/manifest/commit/09d30f2cbcc77d5e30b8d96f494e3784ea2e40d9) ([run](https://github.com/NueloSE/manifest/actions/runs/52658228269)) |
| Upload, deploy and mint | [upload](https://stellar.expert/explorer/testnet/tx/5220d209a5d93047394e8d41a90d95e11e6b3e9baccfc529f2a817d86a4e3d10), [deploy](https://stellar.expert/explorer/testnet/tx/71e6ed24c536f51acfd91f386285c785cd59a887e5e8804b50bd2514b59bbe13), [100,000,000 TREUR for Exchange A](https://stellar.expert/explorer/testnet/tx/868d88cd85929269aff609a08bb2a5224b26a711ef49a17dbdb320a3ab32f5ae) |
| A payment | [`31260ba3…`](https://stellar.expert/explorer/testnet/tx/31260ba3673f0471f4834872309b8ac2e46dc6f1799ae0c5cd7e8225c9d88920), from the last end-to-end run: 2,000 TREUR to Exchange B's account with muxed ID 4462593509016950898, the transfer Exchange B accepted |

A transfer's re-check compares the code of the token that paid it with this hash. To check the code against CI's build:

```bash
stellar contract fetch --id CD7OCDANFI7EANF6DOAYT2OF2DBFZA5F5QPXCJYOY6FOTFBNENXPCM2V --network testnet --out-file demo-token.wasm
shasum -a 256 demo-token.wasm                                   # the hash above
gh attestation verify demo-token.wasm --repo NueloSE/manifest   # GitHub's signed record of the CI run that built it
```

Like the registry, it builds on macOS to the same functions in another order, so a local Mac build has another hash.

## Transactions from the last end-to-end run

`npm run e2e` runs the three stories against a running app, checks each step on Stellar, and saves the hashes to [docs/testnet-run.json](docs/testnet-run.json). The last run, on 30 Dec, was against the live site (`npm run e2e -- https://manifest-seven-zeta.vercel.app`):

| Story 1 | Proof | Payment |
|---|---|---|
| Ana's demo wallet, proved on Stellar | [`fd802cd0…`](https://stellar.expert/explorer/testnet/tx/fd802cd0bb2c3751bee07a8eb430c325107f59c02069c989b18d422318803d49) | [`b886e288…`](https://stellar.expert/explorer/testnet/tx/b886e288f1e50c70626f75d32f79a080177ed4a0315bdcbac013538bbb4d654a): 1,500 DEMOEUR, with the transfer ID as memo ID |
| A new wallet funded by Friendbot, proved with a signed message | Off-chain | [`7ed0d424…`](https://stellar.expert/explorer/testnet/tx/7ed0d424ac676ff6ec91e156407b741a88ef18a3d0a9fba621a7831e76267353): 15 XLM, with the transfer ID as memo ID |
| A new passkey wallet ([deployed](https://stellar.expert/explorer/testnet/tx/0ef945f2b9abaa1c64f7b2ef16519e7e3899af45b3c7a10cf50e19a37332cf59)), proved on Stellar by its passkey | [`24722f04…`](https://stellar.expert/explorer/testnet/tx/24722f045bbf5274b5714d096771867625b8a08a9d7d02fdb86031ca22f44965) | [`adeff063…`](https://stellar.expert/explorer/testnet/tx/adeff0630973e5131349cf1da3d7ddd35e8ea19bd9cec8b0557f7d7847afd85f): 1,500 DEMOEUR through DEMOEUR's token contract |

Before that proof, the run had another passkey sign for the same wallet: the wallet's contract refused it, so nothing reached the chain.

| Story 2 | Commit (the salted hash) | Decision | Payment through the demo token |
|---|---|---|---|
| Ana to Lucas, €2,000, accepted | [`3fdbe237…`](https://stellar.expert/explorer/testnet/tx/3fdbe237901186077ce81edfc8c3591642fd9ae724e9cf043966c2cc7e97a161) | [`50c44784…`](https://stellar.expert/explorer/testnet/tx/50c44784c851b4d0a49d49fa2b085cb5a5299d789ef0990c5c389aa62db075ff): accepted | [`31260ba3…`](https://stellar.expert/explorer/testnet/tx/31260ba3673f0471f4834872309b8ac2e46dc6f1799ae0c5cd7e8225c9d88920): 2,000 TREUR, with the transfer ID as muxed ID |
| Javier to Mariana, €750, rejected | [`54e41115…`](https://stellar.expert/explorer/testnet/tx/54e411154b015320dbc2068ea37bf3f81498c801131e9ed66fd897a6b4980851) | [`15e54c25…`](https://stellar.expert/explorer/testnet/tx/15e54c2521bebd2e330d910267ef5c55d7a86001df4d18a00d7b40f60762e479): rejected | None: Exchange A won't pay, and the token would refuse |

Around those payments, the run had Exchange A try payments the token must refuse, as simulations, which reach no ledger: before each decision and after the rejection (`NotCleared`), a second payment of the accepted transfer (`AlreadyPaid`), and one that names no transfer (`NoTransferId`). The token refused each.

The run recomputes each committed hash from the record and its salt, and checks that the commit transaction, as stored on Stellar, holds none of the record's personal details or its amount.

Each transfer's timeline on the live site shows its steps and re-checks them: [Ana's withdrawal](https://manifest-seven-zeta.vercel.app/transfers/17036149988014639219), [the passkey wallet's withdrawal](https://manifest-seven-zeta.vercel.app/transfers/2229506500784916476), [Ana to Lucas](https://manifest-seven-zeta.vercel.app/transfers/4462593509016950898) and [Javier to Mariana](https://manifest-seven-zeta.vercel.app/transfers/17840419709978102969).

| Story 3 | Proof | Payment |
|---|---|---|
| A new wallet funded by Friendbot, proved on Stellar from its own account | [`7abd583e…`](https://stellar.expert/explorer/testnet/tx/7abd583e1f152f3f858d0681a66098d324d51c1c754487e64920c7667ec9c4fd) | [`498e5694…`](https://stellar.expert/explorer/testnet/tx/498e5694c74b79a828f62f59338a0f6337ac1c1512898bd0a93850fd1e996d0c): 25 XLM from the payer, with the payout ID as memo ID |
| A wallet not on testnet yet, proved with a signed message | Off-chain | [`4abd2901…`](https://stellar.expert/explorer/testnet/tx/4abd2901d95a7566ae83dd9a609904c1a9593c26d32ce6d53ac88150006971cc): 5 XLM that opened its account, with the payout ID as memo ID |

Story 3 involves no exchange: the payer and both payees are new wallets the run makes, and each transaction comes from one of them. Before the proof, the payer's check found none; after it, the proof didn't count for another request, and a stranger's signed message didn't count either.

## Tests and CI

| Part | Tests | What they cover |
|---|---|---|
| Contracts | 59, `cargo test` | Registry (30): who may call what, state changes, events, TTLs, and a smart account proving control through its own `__check_auth`. Passkey wallet (13): WebAuthn signatures, other passkeys and payloads, missing user presence, high-S signatures, and proofs in the registry. Demo token (16), against a real registry: payments between exchanges refused without a transfer ID, before acceptance, after a rejection, between other exchanges and a second time; customers and an exchange's own accounts paid as usual; allowances, burns and overdrafts |
| Library | 191, `npm test -w @manifest/sdk` | Challenges and nonces, SEP-53 and authorization-entry proofs, payout requests and their links, payout-proof checks, earlier payments of a payout on Horizon, payments that open an account, passkey keys and signatures, the demo token's address, muxed destinations and reads, retrying sends after sequence clashes, asking a busy RPC again without ever sending twice, records and their EU and Brazil rules, sealing, discovery |
| App | 143, `npm test -w @manifest/web` | The €1,000 threshold, both stories' routes with Stellar stood in, the token's refusals and a payment whose answer was lost, passkey wallets, one send at a time per account, a plain 503 while testnet's RPC is busy, Exchange B's inbox refusing bad envelopes and payments, timelines and the re-check's verdicts, the registry page's reads |
| End to end | `npm run e2e` | The three stories on testnet, with three kinds of wallet in story 1, the token's refusals in story 2 and both proof methods and the search for earlier payments in story 3, each step checked on Stellar |

CI runs on every push to main and on every pull request: `cargo fmt`, `clippy` and the contract tests, then builds the three contracts and attests each wasm; lint, typecheck, tests and a production build for the library and app; a check that the TypeScript client matches the contract; and a gitleaks scan of the whole git history.

## Repo layout

```text
contracts/registry/        Soroban registry contract (Rust) and its tests
contracts/passkey-wallet/  Soroban smart account that one passkey controls, and its tests
contracts/demo-token/      SEP-41 token that pays between exchanges only for accepted transfers, and its tests
packages/sdk/              TypeScript library: challenges, ownership proofs, payout proofs, passkeys, the registry's typed client, Travel Rule records, sealing and discovery
apps/web/                  Next.js site and API routes: the guided demo, Ana's page, the payouts page, both exchange consoles, timelines and the registry page
scripts/                   npm run setup (testnet accounts, registry, DEMOEUR, the demo token) and npm run e2e (the three stories)
docs/                      The draft SEP, and the last end-to-end run's transaction hashes
.github/workflows/         CI: contract checks and builds, library and app checks, secret scan
```

## Limits

- **Demo data only.** The people are made up, and Exchange B refuses any ID number that doesn't start with TEST. DEMOEUR and TREUR are testnet tokens with no value.
- **Not legal advice.** The record's fields follow our reading of the EU and Brazil rules; check them against the official texts before relying on them. A proof shows control of a wallet, not who the person is.
- **Demo key handling.** One server runs both exchanges and holds their testnet keys, and Ana's demo wallet key, in environment variables. A real exchange keeps its keys in its own key management, on its own servers.
- **One site, two exchanges.** Both home domains are paths on one site. A real exchange serves `stellar.toml` at the root of its own domain.
- **One registry admin.** A single key registers and suspends exchanges. A shared registry would need a multisig or governance in its place.
- **Records live with the exchanges.** Each copy of the app keeps its own: a file when run locally, Redis on the live site. A transfer made on one copy has no timeline on another.
- **The token checks the transfer, not the amount.** The record's amount stays off-chain, with only its salted hash on Stellar, so the demo token can't compare it with the payment; Exchange B checks the amount when it credits the payment. The token pays each transfer once, in a single payment.
- **One account sends for each exchange.** Stellar takes one pending transaction per account at a time, and each demo exchange pays and signs from a single account. The app sends from an account one transaction at a time, taking turns through Redis on the live site, so a busy demo waits its turn rather than failing; a real exchange would spread its sends over several accounts.
- **Minimal payout proofs.** Normal accounts (G) and XLM only: a passkey wallet can't send a transaction itself, so it can't prove for a payout this way yet. The page keeps no record of requests or payments: to warn before a second payment, it reads the payee's latest 1,000 payments on Horizon. Horizon lists a payment a few seconds after it lands, so two payments sent within seconds of each other, from two tabs, can both go through. Anyone with the link sees the payee's wallet and the amount. A throwaway wallet's key sits in the tab's session storage until the tab closes: fine for test XLM, never for real funds.
- **A minimal passkey wallet.** One passkey per wallet, with no recovery: losing the passkey loses the wallet. The contract requires the user-present flag but not user verification, and it doesn't check the site's origin; the passkey itself signs only for the site that made it. Your browser remembers which wallet is yours, so clearing the site's data forgets its address.

## Roadmap

- Discuss the [draft SEP](docs/sep_travelrule.md) with the Stellar community, then propose it to stellar-protocol. It specifies the registry's interface, the two `stellar.toml` fields (the Travel Rule endpoint and encryption key), both ownership-proof methods and the record exchange, with test vectors.
- Payout proofs for passkey wallets and other assets, and a payer's view of many payouts at once.
- More country profiles than the EU's and Brazil's.
- Production key management, one deployment per exchange, and mainnet.

## Licence and credits

[MIT](LICENSE). Built with the [Stellar SDK](https://github.com/stellar/js-stellar-sdk), [soroban-sdk](https://github.com/stellar/rs-soroban-sdk), [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit), [TweetNaCl](https://github.com/dchest/tweetnacl-js) and [Next.js](https://nextjs.org).
