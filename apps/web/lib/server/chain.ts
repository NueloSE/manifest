// Everything the API routes ask of Stellar, in one place: registry reads and
// writes, account lookups, payments and contract events. All of it goes
// through RPC. Route tests replace this module with a stand-in.

import "server-only";
import {
  Asset,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  RegistryClient,
  bytesToHex,
  demoTokenTransfer,
  deployPasskeyWallet,
  getTransfer,
  getVasp,
  isCleared,
  passkeyWalletAddress,
  submitProveControl,
  submitTransaction,
  tokenTransferCall,
  vaspOf,
  whileBusy,
  type SubmittedTransaction,
  type TransferRecord,
  type Vasp,
} from "@manifest/sdk";
import { amountToStroops, stroopsToAmount, type Payout } from "@/lib/withdrawal";
import type { ServerConfig } from "./config";
import { getSendQueue, type SendQueue } from "./send-queue";

export interface AccountState {
  exists: boolean;
  /** Whether the account has a DEMOEUR trustline. */
  trustsDemoeur: boolean;
}

/** A registry event, found by its transfer ID. */
export interface FoundEvent {
  txHash: string;
  ledger: number;
  at: string;
  /** The event's data, as native values. */
  value: unknown;
}

/** What a successful transaction paid, as Stellar recorded it. */
export interface PaymentFacts {
  hash: string;
  ledger: number;
  at: string;
  /** The transaction's source account. */
  source: string;
  /** The memo ID in decimal, or null when the memo isn't an ID. */
  memoId: string | null;
  /**
   * Each payment: a payment operation, or a call to transfer on a token
   * contract. `asset` is "XLM", "CODE:ISSUER", or for a token "CODE:CONTRACT"
   * (just the contract when it's neither DEMOEUR's nor the demo token).
   * `muxedId` is the ID a token payment's muxed destination carried.
   */
  payments: { from: string; to: string; asset: string; amount: string; muxedId: string | null }[];
}

export interface Chain {
  /** The registry ID of the exchange an account belongs to, or null for a self-hosted wallet. */
  vaspOf(account: string): Promise<string | null>;
  latestLedger(): Promise<number>;
  accountState(account: string): Promise<AccountState>;
  /** Sends prove_control with the owner's signed entry; Exchange A pays the fee. */
  submitProveControl(params: {
    owner: string;
    nonce: Uint8Array;
    signedEntry: xdr.SorobanAuthorizationEntry;
  }): Promise<SubmittedTransaction>;
  /** Pays from Exchange A's account, with the transfer ID as memo ID. */
  pay(params: { destination: string; payout: Payout; memoId: string }): Promise<SubmittedTransaction>;
  /**
   * Pays DEMOEUR from Exchange A's account to a contract (C...) wallet,
   * through DEMOEUR's token contract. A contract call can't carry a memo.
   */
  payContract(params: { destination: string; amount: string }): Promise<SubmittedTransaction>;
  /**
   * Pays the demo token (TREUR) from Exchange A's account to another
   * exchange's account, named with the transfer ID as muxed ID. The token
   * refuses unless the registry shows the transfer as accepted, and pays
   * each transfer once.
   */
  payToken(params: { destination: string; transferId: string; amount: string }): Promise<SubmittedTransaction>;
  /**
   * The demo token's payment of a transfer from Exchange A to `destination`,
   * searched from `fromLedger` on; null if none is found.
   */
  findTokenPayment(params: { destination: string; transferId: string; fromLedger: number }): Promise<FoundEvent | null>;
  /** Whether a contract is deployed at a C address, and the hash of the wasm it runs (null for other code). */
  contractCode(address: string): Promise<{ exists: boolean; wasmHash: string | null }>;
  /**
   * Deploys the passkey wallet for this public key, unless it's there.
   * Exchange A pays the fee and gets no say over the wallet. `tx` is null
   * when the wallet was already deployed.
   */
  deployPasskeyWallet(publicKey: Uint8Array): Promise<{ address: string; tx: SubmittedTransaction | null }>;

  getVasp(id: string): Promise<Vasp | null>;
  /** The registry's record of a transfer, or null before anyone commits it. */
  getTransfer(transferId: string): Promise<TransferRecord | null>;
  /** Whether the receiving exchange accepted the transfer. */
  isCleared(transferId: string): Promise<boolean>;
  /** Commits a record's hash, as the sending exchange (its admin is the transaction's source). */
  commit(params: {
    exchange: Keypair;
    transferId: string;
    fromVasp: string;
    toVasp: string;
    payloadHash: Uint8Array;
  }): Promise<SubmittedTransaction>;
  /** Accepts or rejects a committed transfer, as the receiving exchange. */
  decide(params: { exchange: Keypair; transferId: string; accept: boolean }): Promise<SubmittedTransaction>;
  /** A transfer's commit or decision event, searched from `fromLedger` on; null if none is found. */
  findEvent(
    name: "transfer_committed" | "transfer_decided",
    transferId: string,
    fromLedger: number,
  ): Promise<FoundEvent | null>;
  /** A successful transaction's payments and memo; null when there's no such successful transaction. */
  getPayment(txHash: string): Promise<PaymentFacts | null>;
  /** The registry's admin, and the hash of the wasm its instance runs (null for code that isn't wasm). */
  registryInfo(): Promise<{ admin: string; wasmHash: string | null }>;
}

/** Events read per page, and pages read at most, when searching the token's payments. */
const EVENT_PAGE = 100;
const MAX_EVENT_PAGES = 5;

/**
 * Stellar for the routes. Each send from an exchange's account waits its turn
 * in `queue`, so the app's own requests don't collide on that account.
 */
export function getChain(config: ServerConfig, queue: SendQueue = getSendQueue()): Chain {
  const server = new rpc.Server(config.rpcUrl);
  const registry = new RegistryClient({
    contractId: config.registryId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.rpcUrl,
  });
  const exchange = config.exchangeA.keypair;

  /** Whether a contract is deployed at `contractId`, and the hash of the wasm its instance entry names. */
  async function contractCode(contractId: string): Promise<{ exists: boolean; wasmHash: string | null }> {
    const { entries } = await whileBusy(() => server.getLedgerEntries(new Contract(contractId).getFootprint()));
    const data = entries[0]?.val;
    if (data?.type !== "contractData") return { exists: false, wasmHash: null };
    const value = data.contractData.val;
    const executable = value.type === "scvContractInstance" ? value.instance.executable : null;
    const wasmHash = executable?.type === "contractExecutableWasm" ? bytesToHex(executable.wasmHash.toBytes()) : null;
    return { exists: true, wasmHash };
  }

  /** Calls a registry function in a transaction from `source`, which pays and, as the admin, authorizes it. */
  function invoke(source: Keypair, fn: "commit" | "decide", args: Record<string, unknown>) {
    return queue.run(source.publicKey(), () =>
      submitTransaction({
        server,
        source,
        networkPassphrase: config.networkPassphrase,
        operations: [
          Operation.invokeContractFunction({
            contract: config.registryId,
            function: fn,
            args: registry.spec.funcArgsToScVals(fn, args),
          }),
        ],
      }),
    );
  }

  /** Sends operations from Exchange A's account, in its turn. */
  function sendFromExchange(operations: xdr.Operation[], memo?: Memo) {
    return queue.run(exchange.publicKey(), () =>
      submitTransaction({ server, source: exchange, networkPassphrase: config.networkPassphrase, operations, memo }),
    );
  }

  /**
   * Contract events matching `filters`, from `startLedger` on. RPC keeps a
   * window of recent ledgers; asked for older ones, it starts at its oldest.
   */
  async function eventsFrom(filters: rpc.Api.EventFilter[], startLedger: number, limit = EVENT_PAGE) {
    const query = (start: number) => whileBusy(() => server.getEvents({ startLedger: start, filters, limit }));
    try {
      return await query(startLedger);
    } catch (error) {
      const oldest = /ledger range: (\d+)/.exec(String(error))?.[1];
      if (!oldest) throw error;
      return query(Number(oldest));
    }
  }

  /** How a payment through a token contract names its asset: "CODE:CONTRACT" for the tokens this app knows. */
  function tokenAsset(contract: string): string {
    if (contract === config.demoToken.contractId) return `${config.demoToken.code}:${contract}`;
    if (contract === config.demoeur.contractId(config.networkPassphrase)) {
      return `${config.demoeur.getCode()}:${config.demoeur.getIssuer()}`;
    }
    return contract;
  }

  return {
    vaspOf: (account) => vaspOf(registry, account),

    async latestLedger() {
      return (await whileBusy(() => server.getLatestLedger())).sequence;
    },

    async accountState(account) {
      const accountId = Keypair.fromPublicKey(account).xdrAccountId();
      const accountKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
      const trustKey = xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({ accountId, asset: config.demoeur.toTrustLineXdrObject() }),
      );
      // One request for both; a missing entry is simply absent from the answer.
      const { entries } = await whileBusy(() => server.getLedgerEntries(accountKey, trustKey));
      const types = entries.map((entry) => entry.val.type);
      return { exists: types.includes("account"), trustsDemoeur: types.includes("trustline") };
    },

    submitProveControl: ({ owner, nonce, signedEntry }) =>
      queue.run(exchange.publicKey(), () =>
        submitProveControl({
          server,
          source: exchange,
          contractId: config.registryId,
          owner,
          nonce,
          signedEntry,
          networkPassphrase: config.networkPassphrase,
        }),
      ),

    pay({ destination, payout, memoId }) {
      const operation = payout.createsAccount
        ? Operation.createAccount({ destination, startingBalance: payout.amount })
        : Operation.payment({
            destination,
            asset: payout.asset === "DEMOEUR" ? config.demoeur : Asset.native(),
            amount: payout.amount,
          });
      return sendFromExchange([operation], Memo.id(memoId));
    },

    payContract({ destination, amount }) {
      return sendFromExchange([
        Operation.invokeContractFunction({
          contract: config.demoeur.contractId(config.networkPassphrase),
          function: "transfer",
          args: [
            nativeToScVal(exchange.publicKey(), { type: "address" }),
            nativeToScVal(destination, { type: "address" }),
            nativeToScVal(amountToStroops(amount), { type: "i128" }),
          ],
        }),
      ]);
    },

    payToken({ destination, transferId, amount }) {
      return sendFromExchange([
        demoTokenTransfer({
          token: config.demoToken.contractId,
          from: exchange.publicKey(),
          to: destination,
          transferId,
          amount: amountToStroops(amount),
        }),
      ]);
    },

    async findTokenPayment({ destination, transferId, fromLedger }) {
      // The token's transfer event: topics [transfer, from, to], and the
      // muxed ID in its data. Exchange A pays the same account again and
      // again, so the muxed ID picks out this transfer's payment.
      const topics = [
        xdr.ScVal.scvSymbol("transfer").toXDR("base64"),
        nativeToScVal(exchange.publicKey(), { type: "address" }).toXDR("base64"),
        nativeToScVal(destination, { type: "address" }).toXDR("base64"),
      ];
      const filters = [{ type: "contract" as const, contractIds: [config.demoToken.contractId], topics: [topics] }];
      let page = await eventsFrom(filters, fromLedger);
      for (let pages = 1; ; pages++) {
        const event = page.events.find(
          (found) => String((scValToNative(found.value) as { to_muxed_id?: unknown } | null)?.to_muxed_id) === transferId,
        );
        if (event) return { txHash: event.txHash, ledger: event.ledger, at: event.ledgerClosedAt, value: scValToNative(event.value) };
        if (page.events.length < EVENT_PAGE || pages >= MAX_EVENT_PAGES) return null;
        const cursor = page.cursor;
        page = await whileBusy(() => server.getEvents({ filters, cursor, limit: EVENT_PAGE }));
      }
    },

    contractCode,

    async deployPasskeyWallet(publicKey) {
      const address = passkeyWalletAddress({
        deployer: exchange.publicKey(),
        publicKey,
        networkPassphrase: config.networkPassphrase,
      });
      if ((await contractCode(address)).exists) return { address, tx: null };
      try {
        const sent = await queue.run(exchange.publicKey(), () =>
          deployPasskeyWallet({
            server,
            source: exchange,
            networkPassphrase: config.networkPassphrase,
            wasmHash: config.passkeyWalletWasmHash,
            publicKey,
          }),
        );
        return { address, tx: { hash: sent.hash, ledger: sent.ledger } };
      } catch (error) {
        // Two requests for the same key: the other one deployed it first.
        if ((await contractCode(address)).exists) return { address, tx: null };
        throw error;
      }
    },

    getVasp: (id) => getVasp(registry, id),
    getTransfer: (transferId) => getTransfer(registry, transferId),
    isCleared: (transferId) => isCleared(registry, transferId),

    commit: ({ exchange: from, transferId, fromVasp, toVasp, payloadHash }) =>
      invoke(from, "commit", {
        transfer_id: BigInt(transferId),
        from_vasp: fromVasp,
        to_vasp: toVasp,
        payload_hash: payloadHash,
      }),

    decide: ({ exchange: to, transferId, accept }) =>
      invoke(to, "decide", { transfer_id: BigInt(transferId), accept }),

    async findEvent(name, transferId, fromLedger) {
      // The events' topics: [name, transfer ID] for a decision, plus both
      // exchanges for a commit. "*" matches any one topic.
      const topics = [
        xdr.ScVal.scvSymbol(name).toXDR("base64"),
        nativeToScVal(BigInt(transferId), { type: "u64" }).toXDR("base64"),
        ...(name === "transfer_committed" ? ["*", "*"] : []),
      ];
      const response = await eventsFrom([{ type: "contract", contractIds: [config.registryId], topics: [topics] }], fromLedger, 5);
      const event = response.events[0];
      if (!event) return null;
      return { txHash: event.txHash, ledger: event.ledger, at: event.ledgerClosedAt, value: scValToNative(event.value) };
    },

    async getPayment(txHash) {
      const response = await whileBusy(() => server.getTransaction(txHash));
      if (response.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null;
      const parsed = TransactionBuilder.fromXDR(response.envelopeXdr, config.networkPassphrase);
      const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
      const payments = tx.operations.flatMap((op): PaymentFacts["payments"] => {
        if (op.type === "payment") {
          return [
            {
              from: op.source ?? tx.source,
              to: op.destination,
              asset: op.asset.isNative() ? "XLM" : `${op.asset.getCode()}:${op.asset.getIssuer()}`,
              amount: op.amount,
              muxedId: null,
            },
          ];
        }
        const call = tokenTransferCall(op);
        return call
          ? [{ from: call.from, to: call.to, asset: tokenAsset(call.token), amount: stroopsToAmount(call.amount), muxedId: call.muxedId }]
          : [];
      });
      return {
        hash: txHash,
        ledger: response.ledger,
        at: new Date(response.createdAt * 1000).toISOString(),
        source: tx.source,
        memoId: tx.memo.type === "id" ? String(tx.memo.value) : null,
        payments,
      };
    },

    async registryInfo() {
      const [{ result: admin }, code] = await Promise.all([
        whileBusy(() => registry.admin()),
        // The contract's instance entry names the code it runs by the code's SHA-256.
        contractCode(config.registryId),
      ]);
      if (!code.exists) throw new Error(`Stellar has no contract ${config.registryId}`);
      return { admin, wasmHash: code.wasmHash };
    },
  };
}
