## Preamble

```
SEP: To Be Assigned
Title: Travel Rule Discovery, Records and Wallet Ownership Proofs
Author: NueloSE <@NueloSE>
Status: Draft
Created: 2026-12-30
Updated: 2026-12-30
Version: 0.0.3
Discussion: Not opened yet
```

## Simple Summary

When a customer moves crypto-assets out of a regulated exchange, the exchange
may have to do one of two things, depending on where the funds go:

- to another exchange: send that exchange who is paying and who is being paid,
  which is called the Travel Rule;
- to a wallet the customer holds themselves (a self-hosted wallet): check that
  the customer controls that wallet.

This SEP defines how exchanges and other virtual asset service providers
(VASPs) do both on Stellar. A registry contract tells a VASP whether a
destination belongs to another VASP. Two `stellar.toml` fields say where that
VASP takes Travel Rule records and which key encrypts them. The record travels
encrypted and off-chain, and only its salted hash goes on-chain. The receiving
VASP accepts or rejects it on-chain, and only then does the sending VASP pay,
naming the transfer in the payment. For a self-hosted wallet, the customer
proves control by signing a message, or by authorizing a contract call, which
also works for contract accounts such as passkey wallets.

## Dependencies

- [SEP-1](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0001.md)
  (Stellar Info File): this SEP adds two fields.
- [SEP-23](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md)
  (Muxed Account Strkeys): a token payment names its transfer in a muxed
  destination.
- [SEP-41](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0041.md)
  (Soroban Token Interface): `transfer` to a muxed address.
- [SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md)
  (Sign and Verify Messages): the first ownership-proof method.
- [CAP-46-11](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0046-11.md)
  (Soroban Authorization Framework) and
  [CAP-71-02](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071-02.md)
  (Address-bound Soroban address credentials): the second ownership-proof
  method.
- [CAP-67](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0067.md)
  (Unified Asset Events): a payment's transfer ID appears as `to_muxed_id`.
- [IVMS101](https://www.intervasp.org/), the interVASP Messaging Standard: the
  record's data model.
- [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JSON Canonicalization
  Scheme): every hash over JSON.
- NaCl [`crypto_box`](https://nacl.cr.yp.to/box.html) (X25519,
  XSalsa20-Poly1305): record encryption.

## Motivation

The Financial Action Task Force's Recommendation 16 requires originator and
beneficiary information to travel with wire transfers, and Recommendation 15
applies it to VASPs. Jurisdictions now enforce it for crypto-asset transfers:

- **European Union.** [Regulation (EU) 2023/1113](https://eur-lex.europa.eu/eli/reg/2023/1113/oj),
  the Transfer of Funds Regulation (TFR), applies to crypto-asset transfers
  from 30 December 2024. Article 14 lists the information that must accompany
  a transfer, with no minimum amount. Under Article 14(5), for a transfer of
  more than EUR 1,000 to a self-hosted address, the originator's provider must
  take adequate measures to assess whether the address is owned or controlled
  by the originator. The EBA's guidelines EBA/GL/2024/11 give guidance on those
  measures.
- **Brazil.** Banco Central do Brasil Resolution 520 took effect on 2 February
  2026 and phases in the Travel Rule, for cross-border transfers from 2
  February 2027, and Resolution 521 requires providers to identify who owns a
  self-hosted wallet
  ([summary](https://notabene.id/post/brazils-central-bank-regulates-virtual-asset-service-providers-what-bcb-resolutions-mean-for-crypto-compliance)).

No SEP covers this today:

- [SEP-3](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0003.md)
  had a sending institution ask the receiving one for permission, at an
  `AUTH_SERVER` named in its `stellar.toml`. It is Abandoned. It found the
  receiver through federation, signed customer data but didn't encrypt it
  beyond HTTPS, and had nothing for self-hosted wallets.
- [SEP-31](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0031.md)
  moves payments between anchors that already have a business relationship,
  for accounts outside Stellar. It doesn't say which VASP, if any, holds a
  given Stellar account.
- [SEP-10](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0010.md)
  and [SEP-45](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0045.md)
  prove control of an account to a server, to open a session. The proof isn't
  tied to a withdrawal, and nobody else can check it later.

Off-chain Travel Rule networks exist, but two questions are specific to
Stellar: which VASP holds a given Stellar account, and how a Stellar payment
names the transfer whose information it follows. Without a shared answer, each
pair of VASPs must agree on its own, and the owner of a self-hosted wallet has
no standard way to prove control, least of all with a contract account, which
has no key to sign a message with.

## Abstract

This SEP has three parts. A Soroban registry contract lists VASPs and the
accounts each holds. It records ownership proofs and, for each transfer between
VASPs, the record's salted hash and the receiving VASP's decision, and it never
holds personal data. Two `stellar.toml` fields, `TRAVEL_RULE_ENDPOINT`
and `TRAVEL_RULE_ENCRYPTION_KEY`, tell other VASPs where to send records and
how to encrypt them.

For a transfer between VASPs, the originating VASP finds the beneficiary VASP
with the registry's `vasp_of`, seals an IVMS101 record to its key with
`crypto_box`, and posts it. The beneficiary VASP opens it and answers with the
record's salted hash; the originating VASP commits that hash on-chain; the
beneficiary VASP checks the record against it and accepts or rejects it
on-chain. Only then does the originating VASP pay, with the transfer ID as the
payment's memo ID or muxed ID. A token may enforce this order in its own
`transfer`.

For a withdrawal to a self-hosted wallet, the VASP issues a challenge naming
itself, the withdrawal, the wallet, the amount and an expiry. The wallet's
owner proves control by signing the challenge as a SEP-53 message, or by
authorizing the registry's `prove_control` call. Any account can do the
latter, contract accounts included, and anyone can check it later.

## Specification

### Conventions

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this
document are to be interpreted as described in BCP 14
([RFC 2119](https://www.rfc-editor.org/rfc/rfc2119),
[RFC 8174](https://www.rfc-editor.org/rfc/rfc8174)) when, and only when, they
appear in all capitals, as shown here.

- **Canonical JSON** is RFC 8785. For the values this SEP hashes (objects,
  arrays, strings, and integers below 2^53) it means: members sorted by name,
  comparing UTF-16 code units, at every level; no whitespace; strings escaped
  as ECMAScript's `JSON.stringify` escapes them; encoded as UTF-8.
- **SHA-256** is FIPS 180-4. `‖` is concatenation of bytes.
- **hex** is lowercase hexadecimal.
- **base64** is [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648), section 4:
  the standard alphabet, with padding.
- A **registry ID** is a Soroban `Symbol`: 1 to 32 characters from `A-Z`,
  `a-z`, `0-9` and `_`, such as `exchange_a`.
- A **transfer ID** is an integer from 1 to 2^64 − 1. In JSON it is a string
  of decimal digits without leading zeros, because many JSON parsers round
  integers above 2^53.

### Roles

- A **VASP** is a virtual asset service provider, such as an exchange (a
  crypto-asset service provider, or CASP, in EU law).
- The **originating VASP** sends a transfer for its customer, the
  **originator**. The **beneficiary VASP** receives it for its customer, the
  **beneficiary**.
- A **self-hosted wallet** is a Stellar account (`G...`) or contract account
  (`C...`) that the registry links to no VASP.
- The **registry** is a contract with the interface below. The VASPs of a
  network use the same registry (see [Open Questions](#open-questions)).

### Registry contract

A registry implements this interface. Function names, argument types, return
types and error codes are normative.

```rust
pub struct Vasp {
    pub admin: Address,       // acts for the VASP in the registry
    pub home_domain: String,  // serves the VASP's stellar.toml
    pub active: bool,         // false while the VASP is suspended
}

pub enum TransferStatus { Committed, Accepted, Rejected }

pub struct TransferRecord {
    pub from_vasp: Symbol,
    pub to_vasp: Symbol,
    pub payload_hash: BytesN<32>,
    pub status: TransferStatus,
    pub committed_at: u64,        // ledger timestamp of the commit
    pub decided_at: Option<u64>,  // ledger timestamp of the decision
}

pub enum Error {
    NotFound = 1,        // no transfer under this ID
    AlreadyExists = 2,   // a VASP, proof or transfer already exists under this key
    UnknownVasp = 3,     // no VASP under this ID
    AlreadyDecided = 4,  // the transfer already has a decision
    AccountTaken = 5,    // the account is already linked to a VASP
    VaspInactive = 6,    // the VASP is suspended
}

pub trait TravelRuleRegistry {
    // VASPs and their accounts
    fn get_vasp(env: Env, id: Symbol) -> Result<Vasp, Error>;
    fn add_account(env: Env, vasp_id: Symbol, account: Address) -> Result<(), Error>;
    fn vasp_of(env: Env, account: Address) -> Option<Symbol>;

    // Ownership proofs
    fn prove_control(env: Env, owner: Address, nonce: BytesN<32>) -> Result<(), Error>;
    fn has_proof(env: Env, owner: Address, nonce: BytesN<32>) -> bool;

    // Transfers between VASPs
    fn commit(env: Env, transfer_id: u64, from_vasp: Symbol, to_vasp: Symbol,
              payload_hash: BytesN<32>) -> Result<(), Error>;
    fn decide(env: Env, transfer_id: u64, accept: bool) -> Result<(), Error>;
    fn get_transfer(env: Env, transfer_id: u64) -> Result<TransferRecord, Error>;
    fn is_cleared(env: Env, transfer_id: u64) -> bool;
}
```

| Function | Must be authorized by | Behaviour |
|---|---|---|
| `get_vasp(id)` | | The VASP, or `UnknownVasp`. |
| `add_account(vasp_id, account)` | The VASP's `admin`, and `account` unless it is the admin | Links `account` to the VASP. `UnknownVasp` or `VaspInactive` if the VASP is missing or suspended; `AccountTaken` if the account is already linked. |
| `vasp_of(account)` | | The VASP the account is linked to, or `None`. |
| `prove_control(owner, nonce)` | `owner` | Records the pair, or `AlreadyExists` if it is recorded. Anyone may submit the transaction and pay its fee. |
| `has_proof(owner, nonce)` | | Whether the pair is recorded. |
| `commit(transfer_id, from_vasp, to_vasp, payload_hash)` | `from_vasp`'s admin | Stores a `TransferRecord` with status `Committed`. `UnknownVasp` or `VaspInactive` unless both VASPs exist and are active; `AlreadyExists` if the ID is taken. |
| `decide(transfer_id, accept)` | `to_vasp`'s admin | Sets the status to `Accepted` or `Rejected`, and `decided_at`. `NotFound` if there's no such transfer; `VaspInactive` if `to_vasp` is suspended; `AlreadyDecided` unless the status is `Committed`. |
| `get_transfer(transfer_id)` | | The record, or `NotFound`. |
| `is_cleared(transfer_id)` | | `true` only if the status is `Accepted`. |

Each change emits an event. Its first topic is the event's name, followed by
the topics listed; the data is a map of the remaining fields.

| Event | Topics | Data |
|---|---|---|
| `vasp_registered` | `id: Symbol` | `admin: Address`, `home_domain: String` |
| `vasp_status_changed` | `id: Symbol` | `active: bool` |
| `account_linked` | `vasp_id: Symbol` | `account: Address` |
| `control_proved` | `owner: Address` | `nonce: BytesN<32>` |
| `transfer_committed` | `transfer_id: u64`, `from_vasp: Symbol`, `to_vasp: Symbol` | `payload_hash: BytesN<32>` |
| `transfer_decided` | `transfer_id: u64` | `accepted: bool` |

#### Administration

How VASPs join and leave a registry is its operator's policy, which this SEP
doesn't fix, but a registry SHOULD emit `vasp_registered` when a VASP joins and
`vasp_status_changed` when one is suspended or reinstated. The reference
registry has one `admin`, set by its constructor, who calls
`register_vasp(id, admin, home_domain)` (adds an active VASP, or
`AlreadyExists`) and `set_vasp_active(id, active)`. The registry admin can't
act for a VASP: only a VASP's own admin can link its accounts, commit or
decide.

The reference registry keeps VASPs, accounts, proofs and transfers in
persistent storage and, on each write, extends the entry and the contract
instance to the network's maximum time to live. An entry that expires is
archived, not deleted, and can be restored.

### `stellar.toml` fields

| Field | Requirements | Description |
|---|---|---|
| `TRAVEL_RULE_ENDPOINT` | `https://` URL | Where other VASPs post Travel Rule envelopes and payment notices for this VASP. |
| `TRAVEL_RULE_ENCRYPTION_KEY` | base64, 32 bytes | This VASP's X25519 public key: envelopes for it are sealed to this key, and envelopes from it must open with it. |

- The endpoint MUST use `https` and MUST NOT contain a user name or password.
  Clients MAY accept `http` for loopback hosts (`localhost`, `127.0.0.0/8`,
  `[::1]`) during development.
- The key MUST decode to exactly 32 bytes.
- A VASP SHOULD also set `NETWORK_PASSPHRASE`, list its accounts in
  `ACCOUNTS`, and give its legal name as `ORG_NAME` in `[DOCUMENTATION]`. An
  originating VASP MAY use `ORG_NAME` as the beneficiary VASP's legal name in
  a record.
- As SEP-1 requires, the file is served with `Access-Control-Allow-Origin: *`
  and is at most 100 KB.

A beneficiary VASP in the reference deployment on testnet publishes:

```toml
NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"
ACCOUNTS = [ "GCA4XDUZKB76RTP3OLFQLOLMJ2J5RMBQSFAER43WRPVYYPJATRWTYPQN" ]
TRAVEL_RULE_ENDPOINT = "https://manifest-seven-zeta.vercel.app/api/vasps/exchange_b/inbox"
TRAVEL_RULE_ENCRYPTION_KEY = "Syx5CaIo2N02BwLP6WhjilrF5RPMedxJHzAYsuYSRU4="

[DOCUMENTATION]
ORG_NAME = "Exchange B Demo Ltda."
ORG_URL = "https://manifest-seven-zeta.vercel.app/exchange-b"
ORG_DESCRIPTION = "A demo exchange in São Paulo for Manifest, on Stellar testnet. Its customers are made up."
```

#### Discovery

To find the VASP behind a destination address, a VASP:

1. Calls `vasp_of(address)`. `None` means no VASP in the registry holds the
   address, so it is treated as a self-hosted wallet (see
   [Ownership proofs](#ownership-proofs)).
2. Calls `get_vasp(id)`. If the VASP isn't `active`, it MUST NOT send it
   records, nor pay it for a transfer that needs one.
3. Fetches `https://{home_domain}/.well-known/stellar.toml`. It SHOULD NOT
   follow redirects, SHOULD give up after a few seconds (the reference waits
   5), and MUST stop reading after 100 KB. The file MUST be UTF-8.
4. Reads the two fields, and MUST refuse a file where either is missing or
   invalid, or whose `NETWORK_PASSPHRASE` names another network.

A beneficiary VASP discovers the sender of an envelope the same way, from its
`from_vasp`, to learn the key the envelope must open with.

### Ownership proofs

A VASP asks for a proof when its rules require one for a withdrawal to a
self-hosted wallet. The reference implementation asks for one when the amount
is more than EUR 1,000 and `vasp_of(destination)` is `None`, following TFR
Article 14(5).

#### Challenge

The VASP issues a challenge: a JSON object with exactly these six members.

| Member | Type | Value |
|---|---|---|
| `exchange` | string | The VASP's registry ID. |
| `transfer_id` | string | The withdrawal's transfer ID. |
| `owner` | string | The wallet: the withdrawal's destination, a `G...` account or a `C...` contract. |
| `amount` | string | The amount withdrawn: a decimal greater than zero, matching `^(0\|[1-9][0-9]{0,17})(\.[0-9]{1,7})?$`. |
| `asset` | string | What `amount` is in: a code of 1 to 12 letters or digits, such as `EUR`, or a Stellar asset as `CODE:ISSUER`. |
| `expires_at` | number | When the challenge stops being valid, in whole seconds since the Unix epoch: an integer from 1 to 2^53 − 1. |

`amount` and `asset` describe the withdrawal as the customer's account at the
VASP shows it, which may differ from what is paid on-chain: the reference
shows EUR and pays lumens or a euro token.

The VASP MUST set `owner` to the withdrawal's destination, and MUST keep the
challenge with the withdrawal, so that it and others can check the proof later.
It SHOULD set `expires_at` only minutes ahead (the reference allows 10), and
SHOULD accept a proof only for the latest challenge it issued for a
withdrawal.

#### Nonce

```
nonce = SHA-256(canonical JSON of the challenge)
```

Because a challenge has exactly six members, its canonical JSON always has the
form `{"amount":...,"asset":...,"exchange":...,"expires_at":...,"owner":...,"transfer_id":...}`.
Anyone holding the challenge can recompute the nonce.

#### Method 1: signed message

For a `G...` owner only. The VASP builds this text from the challenge, with
lines separated by a single line feed (U+000A) and none after the last line:

```text
Manifest ownership proof

I control this Stellar account:
{owner}

Exchange: {exchange}
Withdrawal: {amount} {asset}
Transfer ID: {transfer_id}
Expires: {expires_at}
Nonce: {nonce}

Signing this moves no funds.
```

`{expires_at}` is the time in UTC as `YYYY-MM-DDTHH:MM:SSZ`, and `{nonce}` is
hex. The first line names the reference implementation for now (see
[Open Questions](#open-questions)).

The wallet signs the text as a SEP-53 message: an ed25519 signature by the
owner's key of `SHA-256("Stellar Signed Message:\n" ‖ text)`. The signature is
64 bytes, sent as base64 or hex. To verify it, the VASP:

1. rebuilds the text from the challenge it issued, never from text the client
   sends;
2. checks that the current time is before `expires_at`;
3. checks that `owner` is a `G...` account;
4. verifies the signature with the public key `owner` names.

This method costs nothing, puts nothing on-chain, and works for an account
that doesn't exist on the ledger yet. It proves control of the key the address
names, not of the account's other signers (see
[Security Concerns](#security-concerns)).

#### Method 2: authorization on-chain

For any owner, `G...` or `C...`. The VASP builds a Soroban authorization entry
for the call `prove_control(owner, nonce)` on the registry:

- credentials for `owner`: `SOROBAN_CREDENTIALS_ADDRESS_V2` (CAP-71-02) by
  default, whose signed payload (`ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS`)
  names the owner. A VASP MAY use `SOROBAN_CREDENTIALS_ADDRESS` for wallets that
  can't sign the V2 payload yet;
- a random entry nonce, which is Soroban's own replay protection and not the
  challenge's nonce;
- no sub-invocations;
- a `signature_expiration_ledger` that covers the challenge's lifetime and
  little more. The reference uses the latest ledger plus ⌈600 / 5⌉ + 10 = 130
  ledgers, for a 10-minute challenge at about 5 seconds a ledger.

The wallet signs the entry's payload, as a wallet's `signAuthEntry` does: a
`G...` account signs SHA-256 of the `HashIdPreimage` XDR with its key, and a
contract account produces whatever its `__check_auth` checks, such as a
WebAuthn assertion whose challenge is that payload. The VASP attaches the
signature and submits the transaction from its own account, paying the fee. It
MUST NOT submit after `expires_at`.

When the transaction succeeds, `has_proof(owner, nonce)` returns `true` and
the registry has emitted `control_proved`. The network itself checked the
authorization: for a `G...` account, against the account's current signers and
thresholds; for a `C...` account, by running its `__check_auth`. So this method
works for multisig accounts, and for contract accounts, which can't sign a
SEP-53 message. The account must exist on the ledger.

Anyone holding the challenge can check the proof: recompute the nonce, then
call `has_proof(owner, nonce)`, or find the `control_proved` event and check
that its ledger closed before `expires_at`.

For a `C...` owner, the VASP SHOULD accept a proof only if the contract runs
code it knows to be a wallet, by its wasm hash (see
[Security Concerns](#security-concerns)).

#### Paying a proved withdrawal

- The VASP MUST NOT pay a withdrawal that needs a proof before the proof
  verifies.
- A payment to a `G...` account SHOULD name the transfer ID: as `MEMO_ID` in a
  classic payment, or as the muxed ID of the destination in a SEP-41
  `transfer`. Under CAP-67, either appears as `to_muxed_id` in the payment's
  `transfer` event.
- A `C...` account has no muxed form and a contract call carries no memo, so a
  payment to it can't name the transfer ID; the VASP's own records link the two
  (see [Open Questions](#open-questions)).

#### Proofs for other payers

Nothing in a challenge or in `prove_control` needs the one who asks to be a
VASP. Anyone who pays out, such as a prize fund, a payroll or a grant program,
MAY ask a payee for a proof the same way:

- `exchange` names whoever asks, in the format of a registry ID, though the
  asker needs no entry in the registry; `transfer_id` names the payout.
- The challenge holds no secret, so it can travel to the payee as it is, for
  example as base64url of its canonical JSON in a link.
- With method 2, the owner MAY submit `prove_control(owner, nonce)` itself, as
  a transaction from its own account: the source account's signature
  authorizes the call, and the owner pays the fee. The account must exist on
  the ledger.
- The payer checks the proof from the challenge alone. It recomputes the nonce,
  then checks that a proof exists and that it landed before `expires_at`:
  `has_proof` answers only the first, so the payer finds the `control_proved`
  event, or reads the registry's storage. In the reference registry, the
  persistent entry `Proof(owner, nonce)` holds the proof's ledger time.
- With method 1, the payee returns the signature, and the payer verifies it as
  above, before `expires_at`.
- The payment SHOULD carry the payout ID as its `MEMO_ID`.
- Before it pays, the payer SHOULD look for a payment to the owner that
  already carries the payout ID, so as not to pay twice. A payer that keeps no
  records finds it on the ledger: Horizon lists an account's payments with
  their memos.

The reference implementation does this for `G...` accounts and payouts in XLM,
in its payouts page and in the third story of its end-to-end run.

### Records between VASPs

When `vasp_of(destination)` names another active VASP, the originating VASP
sends a record before it pays, in this order:

1. builds the record and draws a transfer ID;
2. seals the record and delivers it to the beneficiary VASP's endpoint;
3. commits the record's salted hash on-chain;
4. waits for the beneficiary VASP to decide on-chain;
5. pays, naming the transfer ID;
6. sends a payment notice.

The originating VASP SHOULD draw transfer IDs uniformly at random, so that they
reveal nothing about volume or order and need no coordination between VASPs.

#### Record

A record is a JSON object:

| Member | Value |
|---|---|
| `format` | `"manifest/travel-rule-record/v1"` (see [Open Questions](#open-questions)) |
| `transfer` | The transfer, as below. |
| `ivms101` | The parties, in a subset of IVMS101, as below. |

`transfer` has seven members, all strings:

| Member | Value |
|---|---|
| `transferId` | The transfer ID. |
| `originatingVasp` | The originating VASP's registry ID. |
| `beneficiaryVasp` | The beneficiary VASP's registry ID. |
| `amount` | The amount paid, in the asset's units, as a decimal such as `"2000.00"`, with no more decimals than the asset has (7 for Stellar assets). |
| `asset` | `"XLM"`; `"CODE:ISSUER"` for a Stellar asset; or `"CODE:CONTRACT"` for a token contract (`C...`) that isn't a Stellar asset's contract. |
| `destination` | The `G...` account paid, which the beneficiary VASP holds. |
| `network` | The network passphrase, so a record can't be passed off on another network. |

`ivms101` has four members, named as in IVMS101:

| Member | Content |
|---|---|
| `originator` | `originatorPersons`: one or more persons; `accountNumber`: the originator's account identifiers, such as the Stellar address paid from and the originator's account number at the VASP. |
| `beneficiary` | `beneficiaryPersons`: one or more persons; `accountNumber`: likewise. |
| `originatingVASP` | `{ "originatingVASP": person }` |
| `beneficiaryVASP` | `{ "beneficiaryVASP": person }` |

A person is `{ "naturalPerson": ... }` or `{ "legalPerson": ... }`:

- `naturalPerson`: `name.nameIdentifier`, a list of `primaryIdentifier`
  (family names), `secondaryIdentifier` (given names) and
  `naturalPersonNameIdentifierType` `"LEGL"`; and, optionally,
  `geographicAddress`, `nationalIdentification`, `customerIdentification`,
  `dateAndPlaceOfBirth` (`dateOfBirth`, `placeOfBirth`) and
  `countryOfResidence`.
- `legalPerson`: `name.nameIdentifier`, a list of `legalPersonName` and
  `legalPersonNameIdentifierType` `"LEGL"`; and, optionally,
  `geographicAddress`, `nationalIdentification` (an LEI, with type `LEIX`) and
  `countryOfRegistration`.
- `geographicAddress` is a list of addresses, each with `addressType` (`HOME`,
  `BIZZ` or `GEOG`), `streetName`, `buildingNumber`, `postcode`, `townName`,
  `country` (ISO 3166-1 alpha-2) and, optionally, `countrySubDivision`.
- `nationalIdentification` has `nationalIdentifier`, `nationalIdentifierType`
  (`IDCD`, `CCPT`, `TXID`, `LEIX`, `RAID` or `MISC`) and, optionally,
  `countryOfIssue`.

Every value that isn't an object or a list is a string. A receiver MUST keep
members it doesn't know: they are part of what was hashed.

Which members a record must fill depends on the rules each VASP works under,
which this SEP doesn't fix. As an example, the reference implementation asks,
for both the EU and Brazil, for the originator's name and an account; the
originator's address, national identifier and customer number, or else date
and place of birth; the beneficiary's name and an account; and both VASPs'
legal names. For Brazil it also asks for a CPF or CNPJ (type `TXID`) for each
party who lives in Brazil. That is the reference's reading of the rules, not
legal advice.

#### Payload hash

```
salt         = 32 random bytes, new for each transfer
payload_hash = SHA-256(salt ‖ canonical JSON of the record)
```

Records hold names, dates and ID numbers, which are easy to guess; the salt
stops anyone from confirming a guess by hashing it.

#### Envelope

The originating VASP seals the record for the beneficiary VASP:

```
plaintext  = canonical JSON of { "record": record, "salt": hex(salt) }
box_nonce  = 24 random bytes
ciphertext = crypto_box(plaintext, box_nonce,
                        beneficiary VASP's TRAVEL_RULE_ENCRYPTION_KEY,
                        originating VASP's X25519 secret key)
```

and sends this JSON object, the envelope:

| Member | Value |
|---|---|
| `version` | The number `1`. |
| `transfer_id` | The record's `transferId`. |
| `from_vasp` | The record's `originatingVasp`. |
| `to_vasp` | The record's `beneficiaryVasp`. |
| `sender_key` | base64 of the originating VASP's X25519 public key, which MUST be the one its `stellar.toml` publishes. |
| `box_nonce` | base64, 24 bytes. |
| `ciphertext` | base64, at most 64 KiB once decoded. |

The originating VASP SHOULD seal a record once and send the same envelope on
every retry, so that the hash it commits is always the hash of what it
delivered.

#### Delivery

The originating VASP posts the envelope to the beneficiary VASP's
`TRAVEL_RULE_ENDPOINT`, as `application/json`. The beneficiary VASP:

1. checks the envelope's members (`400 bad_envelope`), that `to_vasp` is
   itself (`400 wrong_recipient`), and that `from_vasp` isn't
   (`400 own_envelope`);
2. discovers `from_vasp` ([Discovery](#discovery); `422 unknown_sender`), and
   checks that `sender_key` is the key its `stellar.toml` publishes
   (`422 wrong_sender_key`);
3. opens the box with its own secret key and the published key, never the
   envelope's (`422 cannot_decrypt`);
4. reads a record and a 32-byte salt from the plaintext (`422 bad_record`), and
   checks that the record's `transferId`, `originatingVasp` and
   `beneficiaryVasp` are the envelope's (`422 mismatch`), that `destination` is
   one of its own accounts (`422 wrong_destination`), and that `network` is its
   network (`422 wrong_network`);
5. computes the payload hash and keeps the record and salt under the transfer
   ID. If it already holds a record under that ID, it answers as before when
   the hash is the same, and with `409 different_record` otherwise;
6. answers `201 Created`:

```json
{ "received": true, "transferId": "9223372036854775808", "payloadHash": "<hex>" }
```

A beneficiary VASP MAY refuse a record for reasons of its own, with `422` and a
code of its own. The reference demo refuses ID numbers that don't start with
`TEST` (`not_test_data`), so real personal data can't reach it.

The originating VASP MUST check that `payloadHash` equals its own payload
hash, and MUST NOT commit if it doesn't.

Every error answer is a JSON object with a message in plain words and a code:

```json
{ "error": "The envelope's sender key isn't the one exchange_a publishes, so it can't be from exchange_a.", "code": "wrong_sender_key" }
```

#### Commit

The originating VASP then calls `commit(transfer_id, from_vasp, to_vasp,
payload_hash)`. If it fails with `AlreadyExists`, an earlier attempt may have
landed without its answer arriving: the commit is the VASP's own only if
`get_transfer` shows the same hash and VASPs. Otherwise the ID is taken, and
the transfer MUST start again with a new ID, record, salt and envelope.

#### Decision

The beneficiary VASP MUST NOT accept a transfer unless `get_transfer` holds the
payload hash it computed, the envelope's `from_vasp` as `from_vasp`, and its
own ID as `to_vasp`. It then
applies its own checks, such as its rules and whether the beneficiary is its
customer, and calls `decide(transfer_id, accept)`. A decision can't change.

#### Payment

The originating VASP:

- MUST read the decision from the registry (`is_cleared` or `get_transfer`),
  not from the beneficiary VASP, and MUST NOT pay unless the status is
  `Accepted`;
- MUST pay the record's `amount` of `asset` to `destination`, from an account
  the registry links to it;
- MUST name the transfer ID in the payment: as `MEMO_ID` in a classic payment,
  or, for a SEP-41 token, by paying the muxed address (SEP-23) made of
  `destination` and the transfer ID. Under CAP-67 both appear as `to_muxed_id`
  in the payment's `transfer` event, so an indexer can join payments to
  `transfer_committed` and `transfer_decided` events by transfer ID;
- SHOULD pay each transfer in a single payment.

#### Payment notice

The originating VASP then posts a notice to the same endpoint:

```json
{
  "type": "payment",
  "transfer_id": "9223372036854775808",
  "from_vasp": "exchange_a",
  "tx_hash": "<the payment transaction's hash: 64 hex characters>"
}
```

A body whose `type` is `"payment"` is a notice; any other body is read as an
envelope. The beneficiary VASP believes a notice only once the payment checks
out on-chain, and checks it against the record it holds, not against the
notice's `from_vasp`:

- `transfer_id` and `tx_hash` are well formed (`400 bad_request`);
- it holds a record for the transfer ID (`404 not_found`) and has accepted it
  (`409 not_accepted`);
- no other transaction has paid the transfer (`409 already_paid`); the same
  notice again gets the same answer;
- the transaction exists and succeeded (`404 no_transaction`);
- it pays `destination` the record's `amount` and `asset`, names the transfer
  ID as above, and comes from an account the registry links to the record's
  `originatingVasp` (`422 payment_mismatch`).

It answers `201 Created` with `{ "paid": true, "transferId": "..." }`. A
beneficiary VASP SHOULD also watch for payments itself rather than rely on
notices. What it does with a payment it can't match, such as returning it, is
up to its own rules.

### Enforcement in a token (optional)

A Stellar asset's rules belong to its issuer, so with most assets the order
above holds only as well as each originating VASP's software. The issuer of a
SEP-41 token contract MAY enforce it in `transfer(from, to, amount)`. When the
registry links `from` and `to` to two different VASPs, the token:

- requires `to` to be a muxed address, whose ID is the transfer ID;
- requires `get_transfer(transfer_id)` to exist, with status `Accepted`,
  between those two VASPs in that direction;
- pays each transfer ID once, and answers `paid(transfer_id) -> bool`.

Other transfers, such as to or from a customer's own wallet, or between one
VASP's accounts, go through as usual. `transfer_from` names no transfer, so it
can't pay between VASPs. The reference token, TREUR, reports these refusals as
`NoTransferId` (5), `NotCleared` (6), `WrongExchanges` (7) and `AlreadyPaid`
(8). Such a token can't check the amount: only the record's salted hash is
on-chain, so the beneficiary VASP checks the amount when it credits the
payment.

## Design Rationale

- **A registry, not account home domains.** An account can set any
  `home_domain`, and a contract account has none, so an account can't say which
  VASP holds it. A SEP-1 back-link (`ACCOUNTS` in the `stellar.toml`) shows
  that a domain claims an account, but not that the account agreed, that the
  domain is a VASP, or whether it is suspended. One registry read, `vasp_of`,
  answers all of these, and a contract can call it too. Linking an account
  needs the account's own authorization, so a VASP can't claim someone's
  self-hosted wallet and so receive the records of withdrawals to it.
- **Hashes on-chain, records off-chain.** Personal data never goes on-chain,
  not even encrypted: a ledger is permanent and public, a key can leak later,
  and data protection law can require deletion. A salted hash gives both VASPs,
  auditors and contracts the same timestamped fact, that this record went from
  this VASP to that one, and reveals nothing until someone shows the record and
  its salt. The originating VASP's admin signs the commit, so the originating
  VASP can't later deny what it sent, which `crypto_box` alone wouldn't give.
- **Decisions on-chain.** The originating VASP and any token read the decision
  from the registry, not from the beneficiary VASP's word, and an auditor sees
  when it was made.
- **Keys in `stellar.toml`.** VASPs already publish SEP-1 files. Two fields
  reuse that root of trust and need no new infrastructure, and the registry
  names the domain whose file counts, so no other domain can stand in for a
  VASP.
- **`crypto_box`.** One well-studied construction gives confidentiality and
  sender authentication between two published keys, with libraries in every
  common language.
- **Deliver, commit, decide, pay.** Each step needs the one before it. Because
  delivery comes before the commit, nothing goes on-chain when the beneficiary
  VASP is unreachable or can't read the record, and every hash committed is
  one the beneficiary VASP has already computed from what it holds. A token or
  a beneficiary VASP can check every step on-chain.
- **The transfer ID as memo ID or muxed ID.** Exchanges on Stellar already
  credit deposits by memo ID. A SEP-41 transfer can't carry a memo, so the ID
  goes in the muxed destination instead, and CAP-67 reports both the same way,
  as `to_muxed_id`.
- **Two proof methods.** A signed message is free and off-chain, but only a
  key can sign one. Authorizing a contract call works for any account, because
  the network checks it as it checks any transaction, multisig thresholds and
  smart accounts' `__check_auth` included. It costs a fee, which the VASP pays,
  and leaves a public record that outlives the VASP's own. SEP-45 also has
  contract accounts sign authorization entries, but checks them by simulation
  to open a session; a VASP that wants no on-chain trace could check a
  `prove_control` entry the same way, at the cost of a proof nobody else can
  check later.
- **One challenge names everything.** Naming the VASP, the withdrawal, the
  wallet, the amount and an expiry stops a proof from being reused for another
  withdrawal, at another VASP, or later. The message states them in words for
  the wallet to show, and its nonce ties the words to the on-chain proof.
- **IVMS101.** It is the data model Travel Rule tools share, so a record can
  be mapped to and from them.
- **Prior art.** SEP-3 also named an endpoint in `stellar.toml` and had the
  sender ask the receiver first; it signed customer data with the sender's
  `SIGNING_KEY` and put the hash of that data in the transaction's memo. This
  SEP keeps that shape, encrypts the data, finds the receiver through a
  registry, keeps a public record of each decision, and covers self-hosted
  wallets.

## Security Concerns

- **Registry administration.** Whoever admits VASPs decides who can receive
  records. A compromised registry admin could register a fake VASP or suspend
  a real one, but can't link an account without the account's authorization,
  nor commit or decide for a VASP. A shared registry SHOULD put its admin under
  multisig or governance.
- **The home domain is trusted.** Whoever controls a VASP's domain can publish
  their own key and endpoint, then read the records sent to that VASP and send
  records in its name. VASPs SHOULD protect their domains (for example with
  DNSSEC, CAA records and monitoring of the file), and clients SHOULD NOT follow
  redirects when fetching it. Keeping the key in the registry would remove this
  dependency (see [Open Questions](#open-questions)).
- **Sender authentication.** `crypto_box` authenticates the sender to the
  receiver: only the sender, or the receiver itself, can make a box that opens
  with the receiver's secret key and the sender's public key. Since the
  receiver could make one too, the box can't prove to anyone else what the
  sender sent. The commit can: the originating VASP's admin signs the hash, and
  the record and salt show what it covers. A beneficiary VASP MUST compare the
  committed hash with its own before accepting.
- **Replay.** An envelope sent again to the same VASP changes nothing (same
  hash) or is refused (another record). Sent to another VASP, it doesn't open,
  and its `to_vasp` is wrong. A payment notice is checked against the chain. A
  proof names the VASP, the withdrawal, the amount and an expiry; the registry
  records each `(owner, nonce)` once; and the entry's nonce stops Soroban from
  accepting the authorization twice. `prove_control` takes `owner` as an
  argument, so even a legacy entry's signature can't serve another account that
  shares the key, and V2 credentials bind the address regardless.
- **What a signature allows.** A SEP-53 message isn't a transaction, and the
  on-chain entry authorizes only `prove_control`, with no sub-invocations, so
  neither can move funds. A phished proof could still tie a wallet to someone
  else's withdrawal, so wallets SHOULD show the whole message, or the whole
  invocation, before signing.
- **Keys a message doesn't cover.** A signed message proves control of the key
  the `G...` address names. If that key no longer signs for the account
  (weight 0), or the account needs several signers, the message overstates
  control. A VASP that cares SHOULD read the account's signers, or ask for the
  on-chain method, which the network checks against them.
- **Contract accounts.** `__check_auth` is code: a contract that authorizes
  anything proves nothing about who controls it. A VASP SHOULD accept on-chain
  proofs from, and pay, only contract accounts whose wasm hash it knows to be a
  wallet's.
- **Privacy.** The registry shows which VASPs transfer to which and when, but
  no amounts or people. An on-chain proof shows that a wallet's owner is a
  customer of the VASP that paid its fee, which the message method doesn't.
  Transfer IDs in payments link them to registry entries. Salted hashes reveal
  nothing about records.
- **No forward secrecy.** The X25519 keys are long-lived, so anyone who later
  learns a VASP's secret key can open the envelopes sent to it that they
  recorded. HTTPS protects envelopes in transit.
- **Open endpoints.** Anyone can post to an endpoint, and each envelope makes
  the receiver read the registry and fetch a `stellar.toml`. Receivers SHOULD
  limit request rates and body sizes, cache discovery briefly, and refuse a
  sender the registry doesn't list as active before decrypting anything.
- **Lost answers.** A commit, decision or payment can land without its answer
  reaching the caller. `AlreadyExists`, `AlreadyDecided` and the token's
  `AlreadyPaid` let the caller read the chain and carry on, instead of acting
  twice.
- **Unknown destinations.** `None` from `vasp_of` means that no VASP in this
  registry holds the address. A VASP outside the registry looks the same as a
  self-hosted wallet.
- **Retention.** Records stay with the VASPs, which keep them as their rules
  require. Ledger entries expire into the archive and can be restored, but a
  VASP SHOULD keep its own copy of the transactions and events it relies on.

## Open Questions

1. **Names in constants.** The message's first line and the record's `format`
   carry the reference implementation's name. Once a number is assigned, they
   would become, for example, `SEP-XX ownership proof` and
   `sep-xx/travel-rule-record/v1`.
2. **Home domains with a path.** SEP-1 home domains are domain names. The
   reference also accepts a port and a path (`host[:port]/path`), so that one
   demo site can serve two VASPs. Should this SEP allow that?
3. **Key rotation.** An envelope doesn't say which key it was sealed to, so a
   VASP can't change its key without refusing envelopes in flight. A key ID in
   the envelope, or two published keys for a time, would allow it.
4. **The key in the registry.** If each VASP's admin set its encryption key and
   endpoint in the registry, DNS and TLS would leave the trust path.
5. **Forward secrecy.** An ephemeral sender key for each envelope, signed with
   the VASP's long-term key, would protect past envelopes if a key leaks.
6. **Challenges in wallets.** How a challenge reaches the wallet is out of
   scope. A standard endpoint or a SEP-7 URI would let wallets show proofs
   natively.
7. **Payments to contract accounts.** A payment to a `C...` account can't name
   the transfer ID.
8. **More than one registry.** Should there be one per network, one per
   jurisdiction, or one shared? How does a VASP find it, and what if two
   disagree about an account?
9. **Reasons for a rejection.** `decide` takes only a bool; reasons travel
   off-chain, if at all.
10. **Changing a VASP's admin or home domain.** The reference registry has no
    function for either.
11. **One SEP or two.** Ownership proofs don't need records between VASPs, and
    could stand alone: proofs for other payers use no record at all.
12. **When a proof was made.** `has_proof` returns only a bool, so a checker
    reads an event or the registry's storage to learn whether the proof came
    before the challenge expired. A getter that returns the proof's ledger time
    would make that one call.

## Reference Implementation

[Manifest](https://github.com/NueloSE/manifest), under the MIT licence:

- `contracts/registry`: the registry, with 30 tests.
- `contracts/demo-token`: TREUR, a SEP-41 token that enforces the order in
  `transfer`, with 16 tests.
- `contracts/passkey-wallet`: a contract account that one passkey controls,
  which proves control through its `__check_auth`, with 13 tests.
- `packages/sdk`: a TypeScript library for challenges, both proof methods,
  proofs for other payers, records, sealing and discovery, with 191 tests.
- `apps/web`: two demo VASPs, Exchange A in Spain and Exchange B in Brazil,
  each with its endpoint and `stellar.toml`, with 143 tests, a guided demo, and
  a payouts page where anyone asks a payee for a proof.

On Stellar testnet, the registry
`CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU` runs code that CI
built and attested (wasm hash
`37daa3a658c00cbd95dede80afd64ca0d980787563c9b4e990ced9fc6aba4a62`). The live
demo at https://manifest-seven-zeta.vercel.app runs its own instance of that
code, `CAFIUHCQIVDHD55MVEG75LNNEXCHJAZFX3PYMC3CODFI3SM3QIN7FDNB`, and the token
`CD7OCDANFI7EANF6DOAYT2OF2DBFZA5F5QPXCJYOY6FOTFBNENXPCM2V`. The repository's
README links each transaction of its last end-to-end run.

## Test Vectors

Computed with the reference library. No secret key appears below: the wallet
key of vectors 1 and 2 was generated for them and then discarded, and the
encryption keys of vector 4 are fixed byte patterns.

### 1. Challenge, nonce and message

Challenge:

```json
{
  "exchange": "exchange_a",
  "transfer_id": "12345678901234567890",
  "owner": "GCWY6OSJQEO4HS32E7GXT4P63H6QBBJNWFWHC5Y3QEWEH7MOCX7GQUQI",
  "amount": "1500.00",
  "asset": "EUR",
  "expires_at": 1798599600
}
```

Canonical JSON:

```
{"amount":"1500.00","asset":"EUR","exchange":"exchange_a","expires_at":1798599600,"owner":"GCWY6OSJQEO4HS32E7GXT4P63H6QBBJNWFWHC5Y3QEWEH7MOCX7GQUQI","transfer_id":"12345678901234567890"}
```

Nonce: `1d3d995ae79d692c3ea568cb9907fe0b8eed5166d9482cb5b6c3ae0f77aa6b72`

Message:

```text
Manifest ownership proof

I control this Stellar account:
GCWY6OSJQEO4HS32E7GXT4P63H6QBBJNWFWHC5Y3QEWEH7MOCX7GQUQI

Exchange: exchange_a
Withdrawal: 1500.00 EUR
Transfer ID: 12345678901234567890
Expires: 2026-12-30T03:00:00Z
Nonce: 1d3d995ae79d692c3ea568cb9907fe0b8eed5166d9482cb5b6c3ae0f77aa6b72

Signing this moves no funds.
```

`SHA-256("Stellar Signed Message:\n" ‖ message)`:
`1fcfd7bfcf9cd77bdd2d623739585d0e290f2830b8d8dc24cb40029d3cb4e196`

The owner's SEP-53 signature, base64:
`kmIO85wj5h+3v5b9IPcigJi08eFuJwI5LCI7Ww8PBQlQLhhy7m4vkAG5RCCAT28OfDp7IgPilrfX4Lw0PdUPAA==`

It verifies at time `1798599000`. At `1798599600` the challenge has expired.

### 2. `prove_control` authorization entry

For the challenge of vector 1, on the registry
`CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU`, network
`Test SDF Network ; September 2015`, entry nonce `1` and
`signature_expiration_ledger` `2000000`.

With `SOROBAN_CREDENTIALS_ADDRESS_V2`, the `HashIdPreimage` XDR, base64:

```
AAAACs7gMC1ZhE0yvcqRXIID3USzP7t+3BkFHqN6vt8o7NRyAAAAAAAAAAEAHoSAAAAAAAAAAACtjzpJgR3Dy3onzXnx/tn9AIUtsWxxdxuBLEP9jhX+aAAAAAAAAAABVNWbpSADLsCXxrG4TyXMk72JMGnNprOY8gC3uaHJeZ8AAAANcHJvdmVfY29udHJvbAAAAAAAAAIAAAASAAAAAAAAAACtjzpJgR3Dy3onzXnx/tn9AIUtsWxxdxuBLEP9jhX+aAAAAA0AAAAgHT2ZWuedaSw+pWjLmQf+C47tUWbZSCy1tsOuD3eqa3IAAAAA
```

Its SHA-256, which the wallet signs:
`458bc0b967b626a01b94ba0455ccb1b6910b27834f6c5ec25df879f388c33776`

The owner's signature, base64:
`L8zurTJ+T50WQBPjhd6vqe8uyT+6eA9px2cMEw1f+EHUs0LmMYH2Z1zY98n11NRA7gV6+/lMWpUk5Ov9DrB9DA==`

With `SOROBAN_CREDENTIALS_ADDRESS`, the preimage, base64:

```
AAAACc7gMC1ZhE0yvcqRXIID3USzP7t+3BkFHqN6vt8o7NRyAAAAAAAAAAEAHoSAAAAAAAAAAAFU1ZulIAMuwJfGsbhPJcyTvYkwac2ms5jyALe5ocl5nwAAAA1wcm92ZV9jb250cm9sAAAAAAAAAgAAABIAAAAAAAAAAK2POkmBHcPLeifNefH+2f0AhS2xbHF3G4EsQ/2OFf5oAAAADQAAACAdPZla551pLD6laMuZB/4Lju1RZtlILLW2w64Pd6prcgAAAAA=
```

Its SHA-256:
`6a4260a03e1091df5f17e9be0df788ee7e95fd3ac298742d33a3ee60ad1b5bfb`

The owner's signature, base64:
`vLMDPgW7bJV5WX2wEh9A7NayuoE4gOBjtuD5DnzSWhG0ghRuAuLx4oPeQknbb49oeYSY22xYXBHX1QRnGwqQAQ==`

### 3. Record and payload hash

A record for transfer ID 2^63, between the reference deployment's accounts,
with made-up people:

```json
{
  "format": "manifest/travel-rule-record/v1",
  "transfer": {
    "transferId": "9223372036854775808",
    "originatingVasp": "exchange_a",
    "beneficiaryVasp": "exchange_b",
    "amount": "2000.00",
    "asset": "TREUR:CD7OCDANFI7EANF6DOAYT2OF2DBFZA5F5QPXCJYOY6FOTFBNENXPCM2V",
    "destination": "GCA4XDUZKB76RTP3OLFQLOLMJ2J5RMBQSFAER43WRPVYYPJATRWTYPQN",
    "network": "Test SDF Network ; September 2015"
  },
  "ivms101": {
    "originator": {
      "originatorPersons": [
        {
          "naturalPerson": {
            "name": {
              "nameIdentifier": [
                {
                  "primaryIdentifier": "Ejemplo Costa",
                  "secondaryIdentifier": "Ana",
                  "naturalPersonNameIdentifierType": "LEGL"
                }
              ]
            },
            "geographicAddress": [
              {
                "addressType": "HOME",
                "streetName": "Calle de la Prueba",
                "buildingNumber": "12",
                "postcode": "28013",
                "townName": "Madrid",
                "country": "ES"
              }
            ],
            "countryOfResidence": "ES",
            "nationalIdentification": {
              "nationalIdentifier": "TEST12345678Z",
              "nationalIdentifierType": "IDCD",
              "countryOfIssue": "ES"
            },
            "customerIdentification": "TEST-A-1001",
            "dateAndPlaceOfBirth": {
              "dateOfBirth": "1991-03-14",
              "placeOfBirth": "Madrid, Spain"
            }
          }
        }
      ],
      "accountNumber": [
        "GDTJBPWKVOQXPGHBW4PIBF5UMPMEDYUB7ZDSSDCTV5H3PPTFCXLZ5K5S",
        "TEST-A-ACC-1001"
      ]
    },
    "beneficiary": {
      "beneficiaryPersons": [
        {
          "naturalPerson": {
            "name": {
              "nameIdentifier": [
                {
                  "primaryIdentifier": "Ejemplo Costa",
                  "secondaryIdentifier": "Lucas",
                  "naturalPersonNameIdentifierType": "LEGL"
                }
              ]
            },
            "geographicAddress": [
              {
                "addressType": "HOME",
                "streetName": "Rua do Teste",
                "buildingNumber": "45",
                "postcode": "01310-100",
                "townName": "São Paulo",
                "countrySubDivision": "SP",
                "country": "BR"
              }
            ],
            "countryOfResidence": "BR",
            "nationalIdentification": {
              "nationalIdentifier": "TEST12345678909",
              "nationalIdentifierType": "TXID",
              "countryOfIssue": "BR"
            },
            "customerIdentification": "TEST-B-2001",
            "dateAndPlaceOfBirth": {
              "dateOfBirth": "1994-07-21",
              "placeOfBirth": "Madrid, Spain"
            }
          }
        }
      ],
      "accountNumber": [
        "GCA4XDUZKB76RTP3OLFQLOLMJ2J5RMBQSFAER43WRPVYYPJATRWTYPQN",
        "TEST-B-ACC-2001"
      ]
    },
    "originatingVASP": {
      "originatingVASP": {
        "legalPerson": {
          "name": {
            "nameIdentifier": [
              {
                "legalPersonName": "Exchange A Demo, S.L.",
                "legalPersonNameIdentifierType": "LEGL"
              }
            ]
          },
          "nationalIdentification": {
            "nationalIdentifier": "TEST00DEMOEXCHANGEA1",
            "nationalIdentifierType": "LEIX"
          },
          "countryOfRegistration": "ES"
        }
      }
    },
    "beneficiaryVASP": {
      "beneficiaryVASP": {
        "legalPerson": {
          "name": {
            "nameIdentifier": [
              {
                "legalPersonName": "Exchange B Demo Ltda.",
                "legalPersonNameIdentifierType": "LEGL"
              }
            ]
          },
          "nationalIdentification": {
            "nationalIdentifier": "TEST00DEMOEXCHANGEB1",
            "nationalIdentifierType": "LEIX"
          },
          "countryOfRegistration": "BR"
        }
      }
    }
  }
}
```

- Its canonical JSON is 2,422 bytes ("São Paulo" takes 10), with SHA-256
  `9f313d6b7902103605692cfab1f0d6a185e3ae25973a64b070deeac493293349`.
- Salt, the bytes 0 to 31:
  `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f`
- Payload hash:
  `25cac9c911850387c9e326fd40a014ea4b20da13252b58b9e50f0901e83ce059`

### 4. Envelope

The record and salt of vector 3, sealed from a sender whose X25519 secret key
is 32 bytes of `0x01` to a receiver whose secret key is 32 bytes of `0x02`,
with a `box_nonce` of 24 bytes of `0x03`:

- Receiver's public key, base64: `zo060cy2M+x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk=`
- Plaintext: 2,507 bytes, SHA-256
  `ab1813700a622a64a10437fe67fefc53d7db7f541fcb6a17fe1b39c1b72c6fd6`
- Ciphertext: 2,523 bytes, SHA-256
  `ab1f40c76be948ff07db9be2fefef29ced014303ffde3e558d8a7cd6005d71f3`

The envelope, with its ciphertext cut short here (3,364 base64 characters in
full):

```json
{
  "version": 1,
  "transfer_id": "9223372036854775808",
  "from_vasp": "exchange_a",
  "to_vasp": "exchange_b",
  "sender_key": "pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=",
  "box_nonce": "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD",
  "ciphertext": "oKSABum6+QT/qfkiXxam/JgJ..."
}
```

Opened with the receiver's secret key and the sender's public key, it gives
back the record and salt, and so the payload hash of vector 3.

### 5. Muxed destination

`GCA4XDUZKB76RTP3OLFQLOLMJ2J5RMBQSFAER43WRPVYYPJATRWTYPQN` with transfer ID
`9223372036854775808` as its ID:
`MCA4XDUZKB76RTP3OLFQLOLMJ2J5RMBQSFAER43WRPVYYPJATRWTZAAAAAAAAAAAAATQE`

## Changelog

- `v0.0.3`: Proofs for other payers: look for an earlier payment of the payout
  before paying.
- `v0.0.2`: Proofs for other payers, such as payouts; open question 12.
- `v0.0.1`: Initial draft.
