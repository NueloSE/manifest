import { Address, StrKey, hash, xdr } from "@stellar/stellar-sdk";

export interface DeployedContractAddressParams {
  /** The account that deploys the contract (G...). */
  deployer: string;
  /** 32 bytes the deployer picks, so one deployer can deploy many contracts. */
  salt: Uint8Array;
  networkPassphrase: string;
}

/**
 * The C address of a contract that `deployer` deploys with `salt`. Stellar
 * derives it from the network, the deployer and the salt alone, so it's
 * known before the deploy, whatever code the contract runs.
 */
export function deployedContractAddress({ deployer, salt, networkPassphrase }: DeployedContractAddressParams): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(deployer).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}
