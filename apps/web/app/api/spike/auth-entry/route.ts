// Builds an authorization preimage for the wallet signing test (/spike).
// Nothing here is submitted to Stellar: the wallet signs, the server checks.

import { Address, StrKey, hash, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { buildAuthEntryPreimage, whileBusy } from "@manifest/sdk";
import { stellarConfig } from "@/lib/stellar";

// A placeholder contract ID until the registry is deployed: no contract exists
// at this address, so the signature can never authorize anything on-chain.
const PLACEHOLDER_CONTRACT = StrKey.encodeContract(hash(new TextEncoder().encode("manifest-spike-placeholder")));

/** How long the signature would stay valid, in ledgers (about 8 minutes). */
const VALID_FOR_LEDGERS = 100;

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const { address, kind } = (body ?? {}) as { address?: unknown; kind?: unknown };

  if (typeof address !== "string" || !StrKey.isValidEd25519PublicKey(address)) {
    return Response.json({ error: "address must be a Stellar account address (G...)" }, { status: 400 });
  }
  if (kind !== "legacy" && kind !== "v2") {
    return Response.json({ error: 'kind must be "legacy" or "v2"' }, { status: 400 });
  }

  let latestLedger: number;
  try {
    const server = new rpc.Server(stellarConfig.rpcUrl);
    latestLedger = (await whileBusy(() => server.getLatestLedger())).sequence;
  } catch {
    return Response.json({ error: "Could not reach Stellar RPC. Try again." }, { status: 502 });
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(PLACEHOLDER_CONTRACT).toScAddress(),
        functionName: "prove_control",
        args: [nativeToScVal(address, { type: "address" }), nativeToScVal(challenge)],
      }),
    ),
    subInvocations: [],
  });

  const validUntilLedgerSeq = latestLedger + VALID_FOR_LEDGERS;
  const preimageXdr = buildAuthEntryPreimage({
    address,
    invocation,
    nonce: crypto.getRandomValues(new BigInt64Array(1))[0]!,
    validUntilLedgerSeq,
    networkPassphrase: stellarConfig.networkPassphrase,
    kind,
  });

  return Response.json({
    preimageXdr,
    kind,
    contractId: PLACEHOLDER_CONTRACT,
    functionName: "prove_control",
    validUntilLedgerSeq,
  });
}
