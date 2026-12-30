// The visitor's own Stellar wallet, through Stellar Wallets Kit: Freighter,
// xBull, Albedo, Varial and the rest behind one picker. The kit touches
// `window`, so it loads in the browser only, on first use.

type Kit = (typeof import("@creit.tech/stellar-wallets-kit"))["StellarWalletsKit"];
let kitPromise: Promise<Kit> | null = null;

export function loadKit(networkPassphrase: string): Promise<Kit> {
  kitPromise ??= Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
  ]).then(
    ([{ StellarWalletsKit, Networks }, { defaultModules }]) => {
      const network = Object.values(Networks).find((n) => n === networkPassphrase) ?? Networks.TESTNET;
      StellarWalletsKit.init({ modules: defaultModules(), network });
      return StellarWalletsKit;
    },
    (error: unknown) => {
      // Let the next call try again, for example after a network blip.
      kitPromise = null;
      throw error;
    },
  );
  return kitPromise;
}

/** Opens the kit's wallet picker and returns the chosen account's address. */
export async function connectWallet(networkPassphrase: string): Promise<string> {
  const kit = await loadKit(networkPassphrase);
  const { address } = await kit.authModal();
  return address;
}

/** Asks the wallet to sign a SEP-53 message; returns the signature as the wallet encodes it. */
export async function walletSignMessage(networkPassphrase: string, address: string, message: string): Promise<string> {
  const kit = await loadKit(networkPassphrase);
  const { signedMessage } = await kit.signMessage(message, { address, networkPassphrase });
  return nonEmpty(signedMessage);
}

/** Asks the wallet to sign a Soroban authorization entry's preimage; returns the signature. */
export async function walletSignAuthEntry(
  networkPassphrase: string,
  address: string,
  preimageXdr: string,
): Promise<string> {
  const kit = await loadKit(networkPassphrase);
  const { signedAuthEntry } = await kit.signAuthEntry(preimageXdr, { address, networkPassphrase });
  return nonEmpty(signedAuthEntry);
}

/** Asks the wallet to sign a transaction from `address`; returns the signed transaction's XDR. */
export async function walletSignTransaction(
  networkPassphrase: string,
  address: string,
  transactionXdr: string,
): Promise<string> {
  const kit = await loadKit(networkPassphrase);
  const { signedTxXdr } = await kit.signTransaction(transactionXdr, { address, networkPassphrase });
  if (!signedTxXdr) throw new Error("The wallet returned no transaction. Try again, or try another wallet.");
  return signedTxXdr;
}

/** Whether an error means the person closed the wallet or declined: a choice, not a failure. */
export function isUserRejection(error: unknown): boolean {
  return /closed|reject|denied|declin|cancel/i.test(errorText(error));
}

/** The message of anything a wallet throws: an Error, a { code, message } object or a string. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

function nonEmpty(signature: string | undefined): string {
  if (!signature) throw new Error("The wallet returned no signature. Try again, or try another wallet.");
  return signature;
}
