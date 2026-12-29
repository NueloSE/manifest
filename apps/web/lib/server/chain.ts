// Everything the API routes ask of Stellar, in one place: registry reads,
// prove_control, account lookups and payments. All of it goes through RPC.
// Route tests replace this module with a stand-in.

import "server-only";
import { Asset, Keypair, Memo, Operation, rpc, xdr } from "@stellar/stellar-sdk";
import {
  RegistryClient,
  submitProveControl,
  submitTransaction,
  vaspOf,
  type SubmittedTransaction,
} from "@manifest/sdk";
import type { Payout } from "@/lib/withdrawal";
import type { ServerConfig } from "./config";

export interface AccountState {
  exists: boolean;
  /** Whether the account has a DEMOEUR trustline. */
  trustsDemoeur: boolean;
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
  /** Pays a withdrawal from Exchange A's account, with the transfer ID as memo ID. */
  pay(params: { destination: string; payout: Payout; memoId: string }): Promise<SubmittedTransaction>;
}

export function getChain(config: ServerConfig): Chain {
  const server = new rpc.Server(config.rpcUrl);
  const registry = new RegistryClient({
    contractId: config.registryId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.rpcUrl,
  });
  const exchange = config.exchangeA.keypair;

  return {
    vaspOf: (account) => vaspOf(registry, account),

    async latestLedger() {
      return (await server.getLatestLedger()).sequence;
    },

    async accountState(account) {
      const accountId = Keypair.fromPublicKey(account).xdrAccountId();
      const accountKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
      const trustKey = xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({ accountId, asset: config.demoeur.toTrustLineXdrObject() }),
      );
      // One request for both; a missing entry is simply absent from the answer.
      const { entries } = await server.getLedgerEntries(accountKey, trustKey);
      const types = entries.map((entry) => entry.val.type);
      return { exists: types.includes("account"), trustsDemoeur: types.includes("trustline") };
    },

    submitProveControl: ({ owner, nonce, signedEntry }) =>
      submitProveControl({
        server,
        source: exchange,
        contractId: config.registryId,
        owner,
        nonce,
        signedEntry,
        networkPassphrase: config.networkPassphrase,
      }),

    pay({ destination, payout, memoId }) {
      const operation = payout.createsAccount
        ? Operation.createAccount({ destination, startingBalance: payout.amount })
        : Operation.payment({
            destination,
            asset: payout.asset === "DEMOEUR" ? config.demoeur : Asset.native(),
            amount: payout.amount,
          });
      return submitTransaction({
        server,
        source: exchange,
        networkPassphrase: config.networkPassphrase,
        operations: [operation],
        memo: Memo.id(memoId),
      });
    },
  };
}
