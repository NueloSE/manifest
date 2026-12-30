// The re-check's link to Stellar, for the browser: the registry through
// Stellar RPC, and transactions through RPC while it keeps them (about a
// week), then Horizon, which keeps them all. Both are public testnet
// services that allow calls from any web page, so nothing here goes through
// this app's server. The timeline page loads this module only when someone
// clicks "Re-check against Stellar".

import {
  Address,
  Contract,
  FeeBumpTransaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  RegistryClient,
  base64ToBytes,
  bytesToHex,
  demoTokenPaid,
  getTransfer,
  getVasp,
  hasProof,
  isCleared,
  vaspOf,
  whileBusy,
} from "@manifest/sdk";
import { runChecks, type Check, type OperationFacts, type RecheckConfig, type StellarReader, type TransactionFacts } from "./recheck";
import type { RecheckSubject } from "./timeline";

export interface BrowserRecheckConfig extends RecheckConfig {
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
}

export function recheck(subject: RecheckSubject, config: BrowserRecheckConfig): Promise<Check[]> {
  return runChecks(subject, stellarReader(config), config);
}

/** Reads Stellar testnet directly. Each question is asked once per re-check, however many checks need it. */
export function stellarReader(config: BrowserRecheckConfig): StellarReader {
  const server = new rpc.Server(config.rpcUrl);
  const registry = new RegistryClient({
    contractId: config.registryId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.rpcUrl,
  });

  return {
    vaspOf: once((account: string) => vaspOf(registry, account)),
    getVasp: once(async (id: string) => {
      const vasp = await getVasp(registry, id);
      return vasp ? { homeDomain: vasp.home_domain, active: vasp.active } : null;
    }),
    getTransfer: once(async (id: string) => {
      const record = await getTransfer(registry, id);
      return record
        ? {
            status: record.status.tag,
            payloadHash: bytesToHex(record.payload_hash),
            from: record.from_vasp,
            to: record.to_vasp,
          }
        : null;
    }),
    isCleared: once((id: string) => isCleared(registry, id)),
    hasProof: (owner, nonce) => hasProof(registry, owner, nonce),
    transaction: once((hash: string) => readTransaction(server, config, hash)),
    contractCode: once(async (address: string) => {
      // A contract's instance entry names the code it runs by the code's SHA-256.
      const { entries } = await whileBusy(() => server.getLedgerEntries(new Contract(address).getFootprint()));
      const data = entries[0]?.val;
      if (data?.type !== "contractData") return { exists: false, wasmHash: null };
      const value = data.contractData.val;
      const executable = value.type === "scvContractInstance" ? value.instance.executable : null;
      return {
        exists: true,
        wasmHash: executable?.type === "contractExecutableWasm" ? bytesToHex(executable.wasmHash.toBytes()) : null,
      };
    }),
    tokenPaid: (token, id) => demoTokenPaid(server, config.networkPassphrase, token, id),
  };
}

async function readTransaction(server: rpc.Server, config: BrowserRecheckConfig, hash: string): Promise<TransactionFacts | null> {
  const found = await whileBusy(() => server.getTransaction(hash));
  if (found.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
    return transactionFacts(hash, TransactionBuilder.fromXDR(found.envelopeXdr, config.networkPassphrase), {
      successful: found.status === rpc.Api.GetTransactionStatus.SUCCESS,
      ledger: found.ledger,
      bytes: [found.envelopeXdr.toXDR(), found.resultMetaXdr.toXDR()],
    });
  }

  // Older than RPC's window: Horizon keeps every transaction since the last testnet reset.
  const response = await fetch(`${config.horizonUrl}/transactions/${hash}`, { headers: { accept: "application/json" } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Horizon answered ${response.status}.`);
  const body = (await response.json()) as { successful: boolean; ledger: number; envelope_xdr: string };
  return transactionFacts(hash, TransactionBuilder.fromXDR(body.envelope_xdr, config.networkPassphrase), {
    successful: body.successful,
    ledger: body.ledger,
    bytes: [base64ToBytes(body.envelope_xdr) ?? new Uint8Array()],
  });
}

function transactionFacts(
  hash: string,
  parsed: Transaction | FeeBumpTransaction,
  stored: { successful: boolean; ledger: number; bytes: Uint8Array[] },
): TransactionFacts {
  // The envelope must hash to what was asked for, so no server can swap in another transaction.
  if (bytesToHex(parsed.hash()) !== hash) throw new Error(`Stellar sent back a different transaction for ${hash}.`);
  const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  return {
    hash,
    ...stored,
    source: tx.source,
    memoId: tx.memo.type === "id" ? String(tx.memo.value) : null,
    operations: tx.operations.map((op) => operationFacts(op, tx.source)),
  };
}

function operationFacts(op: Transaction["operations"][number], txSource: string): OperationFacts {
  switch (op.type) {
    case "payment":
      return {
        type: "payment",
        from: op.source ?? txSource,
        to: op.destination,
        asset: op.asset.isNative() ? "XLM" : `${op.asset.getCode()}:${op.asset.getIssuer()}`,
        amount: op.amount,
      };
    case "createAccount":
      return { type: "createAccount", from: op.source ?? txSource, to: op.destination, amount: op.startingBalance };
    case "invokeHostFunction": {
      const call = op.func.type === "hostFunctionTypeInvokeContract" ? op.func.invokeContract : null;
      if (!call) return { type: "other", name: op.func.type };
      return {
        type: "invoke",
        contract: Address.fromScAddress(call.contractAddress).toString(),
        fn: call.functionName.toString(),
        args: call.args.map((arg) => scValToNative(arg)),
      };
    }
    default:
      return { type: "other", name: op.type };
  }
}

/** Remembers each answer, so checks that ask the same question share one request; a failed one is asked again next time. */
function once<A, R>(ask: (arg: A) => Promise<R>): (arg: A) => Promise<R> {
  const answers = new Map<A, Promise<R>>();
  return (arg) => {
    let answer = answers.get(arg);
    if (!answer) {
      answer = ask(arg);
      answers.set(arg, answer);
      answer.catch(() => answers.delete(arg));
    }
    return answer;
  };
}
