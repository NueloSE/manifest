"use client";

// Story 1 in the browser: Ana withdraws from Exchange A to a wallet she holds.
// Choose the wallet and amount, prove the wallet is yours if the amount is
// above €1,000, then Exchange A pays. Each step calls this app's API; signing
// happens in the visitor's wallet or passkey, or on the server for the demo
// wallet.

import { Check, ChevronRight, Info, KeyRound, Loader2, Scale, ShieldCheck, Wallet } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Address } from "@/components/address";
import { Alert } from "@/components/alert";
import { Button, focusRing } from "@/components/button";
import { CARD } from "@/components/card";
import { StatusBadge } from "@/components/status-badge";
import { TextLink } from "@/components/text-link";
import { TxLink } from "@/components/tx-link";
import { RequestError, getJson, postJson } from "@/lib/api";
import { formatAssetAmount, formatEuros, formatWholeEuros, truncateMiddle } from "@/lib/format";
import {
  createPasskey,
  isPasskeyCancel,
  noSavedPasskeyWallets,
  passkeyChallengeFor,
  passkeyErrorText,
  passkeysSupported,
  preloadPasskeyCode,
  savePasskeyWallet,
  savedPasskeyWallets,
  signWithPasskey,
  subscribeToPasskeyWallets,
  toHex,
  type PasskeyAnswer,
} from "@/lib/passkey";
import type { ReadyConfig } from "@/lib/public-config";
import { connectWallet, errorText, isUserRejection, walletSignAuthEntry, walletSignMessage } from "@/lib/wallet";
import {
  CHALLENGE_TTL_SECONDS,
  DEMO_EUR_PER_XLM,
  MAX_WITHDRAWAL_EUR,
  PROOF_THRESHOLD_EUR,
  centsToEuros,
  isContractAddress,
  parseEuroCents,
  proofRequired,
  type IssuedChallenge,
  type ProofMethod,
  type Withdrawal,
} from "@/lib/withdrawal";

/** A withdrawal picked up from the URL's ?transfer=, or the ID that wasn't found. */
export type Resume = { withdrawal: Withdrawal } | { missing: string } | null;

type WalletChoice = "demo" | "own" | "passkey";

/** What the page is waiting for. */
type Step =
  | "idle"
  | "connecting"
  | "passkey"
  | "deploying"
  | "creating"
  | "challenge"
  | "signing"
  | "submitting"
  | "verifying"
  | "paying";

/** What a wallet sends to prove it: a signature, or a passkey's answer. */
type Signed = { signature: string } | { passkey: PasskeyAnswer };

interface Problem {
  /** The part of the flow it belongs to, which is also what Try again repeats. */
  where: "connect" | "passkey" | "create" | "prove" | "pay";
  title: string;
  message: string;
  /** A choice the person made, such as cancelling in the wallet: shown calmly, not as an error. */
  calm?: boolean;
}

const PROVING: Step[] = ["challenge", "signing", "submitting", "verifying"];
const THRESHOLD = formatWholeEuros(PROOF_THRESHOLD_EUR);
const AMOUNT_RULE = `Enter an amount from €0.01 to ${formatWholeEuros(MAX_WITHDRAWAL_EUR)}, with at most 2 decimals.`;

export function WithdrawalFlow({ config, resume }: { config: ReadyConfig; resume: Resume }) {
  const demoAddress = config.demoWallet?.address ?? null;
  const resumed = resume !== null && "withdrawal" in resume ? resume.withdrawal : null;
  const isDemo = (address: string) => address === demoAddress;
  const kindOf = (address: string): WalletChoice =>
    isDemo(address) ? "demo" : isContractAddress(address) ? "passkey" : "own";

  const [choice, setChoice] = useState<WalletChoice>(() =>
    resumed ? kindOf(resumed.destination) : demoAddress ? "demo" : "own",
  );
  const [ownAddress, setOwnAddress] = useState<string | null>(null);
  const [amount, setAmount] = useState("1500");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [withdrawal, setWithdrawal] = useState<Withdrawal | null>(resumed);
  const [missing, setMissing] = useState(resume !== null && "missing" in resume ? resume.missing : null);
  const [chosenMethod, setChosenMethod] = useState<ProofMethod>("onchain");
  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<Problem | null>(null);
  // A passkey made this visit whose wallet isn't on Stellar yet, so trying
  // again doesn't make a second passkey.
  const [newPasskey, setNewPasskey] = useState<{ credentialId: string; publicKey: string } | null>(null);
  // What the passkey signed, for "What the wallet signs".
  const [signedPayload, setSignedPayload] = useState<{ nonce: string; hex: string } | null>(null);
  // Facts only the browser knows; the server renders null and no wallets.
  const passkeyReady = useSyncExternalStore(subscribeToNothing, passkeysSupported, () => null);
  const passkeyWallets = useSyncExternalStore(subscribeToPasskeyWallets, savedPasskeyWallets, noSavedPasskeyWallets);
  const passkeyWallet = passkeyWallets[0] ?? null;

  // When the element with focus goes away (the form after Withdraw, the
  // Prove button after the proof), focus moves to what replaced it.
  const focusNext = useRef<"start" | "summary" | "proof" | "passkeyWallet" | null>(null);
  const startHeading = useRef<HTMLHeadingElement>(null);
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const proofResult = useRef<HTMLDivElement>(null);
  const passkeyWalletRow = useRef<HTMLDivElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const connectButton = useRef<HTMLButtonElement>(null);
  const passkeyButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const target = focusNext.current;
    if (target === null) return;
    focusNext.current = null;
    const targets = { start: startHeading, summary: summaryHeading, proof: proofResult, passkeyWallet: passkeyWalletRow };
    targets[target].current?.focus();
  });

  const busy = step !== "idle";
  const makingPasskey = step === "passkey" || step === "deploying";
  const passkeyDestination = withdrawal !== null && isContractAddress(withdrawal.destination);
  // An on-chain proof needs the account to exist: the network checks the
  // signature against the account's signers. A passkey wallet proves on
  // chain only: it's a contract, with no key that could sign a message.
  const onchainPossible = withdrawal !== null && !withdrawal.payout.createsAccount;
  const method: ProofMethod = passkeyDestination ? "onchain" : onchainPossible ? chosenMethod : "message";

  // Signing with a passkey needs the Stellar SDK: fetch it while the person reads.
  const passkeyInPlay = withdrawal ? passkeyDestination : choice === "passkey";
  useEffect(() => {
    if (passkeyInPlay) preloadPasskeyCode();
  }, [passkeyInPlay]);

  function choose(kind: WalletChoice) {
    setChoice(kind);
    setWalletError(null);
    if (problem?.where === "connect" || problem?.where === "passkey") setProblem(null);
  }

  async function connect() {
    setProblem(null);
    setWalletError(null);
    setStep("connecting");
    try {
      setOwnAddress(await connectWallet(config.networkPassphrase));
    } catch (error) {
      // Closing the wallet picker is a choice, not a failure.
      if (!isUserRejection(error)) {
        setProblem({ where: "connect", title: "Couldn't connect the wallet", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  /** Makes a passkey on this device, then puts its wallet on Stellar. */
  async function makePasskeyWallet() {
    if (busy) return;
    setProblem(null);
    setWalletError(null);
    try {
      let made = newPasskey;
      if (made === null) {
        setStep("passkey");
        const { credentialId, publicKey } = await createPasskey();
        made = { credentialId, publicKey: toHex(publicKey) };
        setNewPasskey(made);
      }
      setStep("deploying");
      const { address } = await postJson<{ address: string }>("/api/passkey-wallets", { publicKey: made.publicKey });
      setNewPasskey(null);
      focusNext.current = "passkeyWallet";
      savePasskeyWallet({ address, credentialId: made.credentialId, createdAt: new Date().toISOString() });
    } catch (error) {
      if (!(error instanceof RequestError) && isPasskeyCancel(error)) {
        setProblem({
          where: "passkey",
          calm: true,
          title: "No passkey was made",
          message: "The prompt closed before it finished. Create the wallet when you're ready.",
        });
      } else {
        setProblem({ where: "passkey", title: "Couldn't create the passkey wallet", message: passkeyErrorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setProblem(null);
    const destination =
      choice === "demo" ? demoAddress : choice === "own" ? ownAddress : (passkeyWallet?.address ?? null);
    const cents = parseEuroCents(amount);
    setWalletError(
      destination
        ? null
        : choice === "passkey"
          ? "Create your passkey wallet first, or choose another wallet."
          : "Connect your wallet first, or choose Ana's demo wallet.",
    );
    setAmountError(cents === null ? AMOUNT_RULE : null);
    if (!destination) return (choice === "passkey" ? passkeyButton : connectButton).current?.focus();
    if (cents === null) return amountInput.current?.focus();

    setStep("creating");
    try {
      const created = await postJson<Withdrawal>("/api/withdrawals", { amount: centsToEuros(cents), destination });
      window.history.replaceState(null, "", `?transfer=${created.id}`);
      focusNext.current = "summary";
      setMissing(null);
      setWithdrawal(created);
      // At €1,000 or less, Exchange A pays straight away.
      if (!created.proofRequired) await pay(created.id);
    } catch (error) {
      if (error instanceof RequestError && error.code === "bad_amount") {
        setAmountError(error.message);
        amountInput.current?.focus();
      } else {
        setProblem({ where: "create", title: "Couldn't start the withdrawal", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  async function prove() {
    if (!withdrawal || busy) return;
    const { id, destination } = withdrawal;
    const how = method;
    setProblem(null);
    let proved: Withdrawal;
    try {
      // A fresh challenge each time, so a retry never signs an expired one.
      setStep("challenge");
      const issued = await postJson<IssuedChallenge>("/api/proofs/challenge", { transferId: id });
      setWithdrawal((current) => current && { ...current, challenge: issued });

      setStep("signing");
      const signed = await sign(destination, issued, how);

      setStep(how === "onchain" ? "submitting" : "verifying");
      proved = await postJson<Withdrawal>(how === "onchain" ? "/api/proofs/submit" : "/api/proofs/verify", {
        transferId: id,
        ...signed,
      });
    } catch (error) {
      setStep("idle");
      if (!(error instanceof RequestError) && isPasskeyCancel(error)) {
        setProblem({
          where: "prove",
          calm: true,
          title: "The passkey didn't sign",
          message:
            "Nothing was signed or sent. If your device found no passkey for this wallet, it's in another browser or on another device.",
        });
        return;
      }
      if (!(error instanceof RequestError) && isUserRejection(error)) {
        setProblem({
          where: "prove",
          calm: true,
          title: "You cancelled the signature",
          message: "Nothing was signed or sent. Prove the wallet when you're ready.",
        });
        return;
      }
      const current = await refetchAfterConflict(id, error);
      if (current && current.status !== "waiting_for_proof") return;
      const message = error instanceof DOMException ? passkeyErrorText(error) : errorText(error);
      setProblem({ where: "prove", title: "The proof didn't go through", message });
      return;
    }
    focusNext.current = "proof";
    setWithdrawal(proved);
    await pay(id);
  }

  async function sign(destination: string, issued: IssuedChallenge, how: ProofMethod): Promise<Signed> {
    if (isDemo(destination)) {
      const { signature } = await postJson<{ signature: string }>("/api/demo/wallet/sign", {
        transferId: issued.challenge.transfer_id,
        method: how,
      });
      return { signature };
    }
    if (isContractAddress(destination)) {
      // The passkey signs the authorization's payload, and on Stellar the
      // wallet's contract checks that signature. A browser that didn't make
      // this wallet offers every passkey it has for this site.
      const challenge = await passkeyChallengeFor(issued.authEntry.preimageXdr);
      setSignedPayload({ nonce: issued.nonce, hex: toHex(challenge) });
      const saved = passkeyWallets.find((wallet) => wallet.address === destination);
      return { passkey: await signWithPasskey(challenge, saved?.credentialId ?? null) };
    }
    // The wallet must be on the account the withdrawal pays. After a reload
    // nothing is connected yet, so ask for the wallet again.
    let address = ownAddress;
    if (address !== destination) {
      address = await connectWallet(config.networkPassphrase);
      setOwnAddress(address);
    }
    if (address !== destination) {
      throw new Error(
        `This withdrawal pays ${truncateMiddle(destination)}, but your wallet is on ${truncateMiddle(address)}. ` +
          "Switch to that account in your wallet, then try again.",
      );
    }
    if (how === "onchain") {
      return { signature: await walletSignAuthEntry(config.networkPassphrase, destination, issued.authEntry.preimageXdr) };
    }
    if (issued.message === null) throw new Error("This wallet can't sign messages. Use the on-chain proof instead.");
    return { signature: await walletSignMessage(config.networkPassphrase, destination, issued.message) };
  }

  async function pay(id: string) {
    setProblem(null);
    setStep("paying");
    try {
      setWithdrawal(await postJson<Withdrawal>(`/api/transfers/${id}/pay`));
    } catch (error) {
      const current = await refetchAfterConflict(id, error);
      if (current?.status !== "paid") {
        setProblem({ where: "pay", title: "The payment didn't go through", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  /** A conflict can mean another tab moved the withdrawal on: load its current state. */
  async function refetchAfterConflict(id: string, error: unknown): Promise<Withdrawal | null> {
    if (!(error instanceof RequestError) || error.status !== 409) return null;
    try {
      const current = await getJson<Withdrawal>(`/api/transfers/${id}`);
      setWithdrawal(current);
      return current;
    } catch {
      return null;
    }
  }

  function startOver() {
    window.history.replaceState(null, "", window.location.pathname);
    focusNext.current = "start";
    setWithdrawal(null);
    setMissing(null);
    setProblem(null);
    setAmountError(null);
    setWalletError(null);
  }

  const cents = parseEuroCents(amount);
  const announcement = progressText(step, withdrawal ? kindOf(withdrawal.destination) : choice);

  return (
    <div className="flex flex-col gap-6">
      {/* One live region for progress; errors announce themselves through their alerts. */}
      <p role="status" className="sr-only">
        {announcement || (withdrawal?.status === "paid" ? "Paid." : "")}
      </p>

      {missing !== null && withdrawal === null && (
        <Alert tone="info" title={`There's no withdrawal ${truncateMiddle(missing, 6)} here`}>
          It may have been made on another server, or its record was cleared. Start a new one below.
        </Alert>
      )}

      {withdrawal === null ? (
        <section aria-labelledby="start-heading" className={CARD}>
          <div className="flex flex-col gap-1">
            <h2 id="start-heading" ref={startHeading} tabIndex={-1} className="font-display text-2xl leading-tight text-balance outline-hidden">
              New withdrawal
            </h2>
            <p className="text-sm text-pretty text-muted-foreground">
              Exchange A holds Ana&apos;s euros. Choose where they go and how much.
            </p>
          </div>

          <form onSubmit={create} noValidate className="flex flex-col gap-6">
            <fieldset
              aria-describedby={walletError ? "wallet-error" : undefined}
              className="flex min-w-0 flex-col gap-3"
            >
              <legend className="mb-3 text-sm font-medium">Send to</legend>
              <div className="grid gap-3">
                <RadioCard
                  name="wallet"
                  checked={choice === "demo"}
                  disabled={!demoAddress || busy}
                  onChange={() => choose("demo")}
                  title="Ana's demo wallet"
                >
                  {demoAddress
                    ? "A testnet wallet this demo holds, so you can try it without one. Receives DEMOEUR."
                    : "This server has no demo wallet. Run npm run setup to add one."}
                </RadioCard>
                <RadioCard
                  name="wallet"
                  checked={choice === "own"}
                  disabled={busy}
                  onChange={() => choose("own")}
                  title="My own wallet"
                >
                  Freighter, xBull, Albedo and others, on testnet. Receives test XLM at €{DEMO_EUR_PER_XLM} per XLM.
                </RadioCard>
                <RadioCard
                  name="wallet"
                  checked={choice === "passkey"}
                  disabled={passkeyReady === false || busy}
                  onChange={() => choose("passkey")}
                  title="A passkey wallet"
                >
                  {passkeyReady === false
                    ? "This browser can't use passkeys on this page. Try a current Chrome, Safari, Edge or Firefox."
                    : "A smart wallet on Stellar that only your passkey controls: Touch ID, Face ID, Windows Hello or your phone. Receives DEMOEUR."}
                </RadioCard>
              </div>

              {choice === "demo" && demoAddress && (
                <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                  Ana&apos;s address <Address value={demoAddress} label="Ana's wallet address" />
                </p>
              )}
              {choice === "own" &&
                (ownAddress ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm text-muted-foreground">Connected</span>
                    <Address value={ownAddress} label="your wallet address" />
                    <Button variant="ghost" onClick={connect} loading={step === "connecting"} disabled={busy}>
                      Switch wallet
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      ref={connectButton}
                      variant="secondary"
                      onClick={connect}
                      loading={step === "connecting"}
                      disabled={busy}
                    >
                      {step !== "connecting" && <Wallet aria-hidden className="size-4" />}
                      {step === "connecting" ? "Waiting for your wallet…" : "Connect wallet"}
                    </Button>
                    <span className="text-sm text-muted-foreground">Use a testnet account.</span>
                  </div>
                ))}
              {choice === "passkey" &&
                (passkeyWallet ? (
                  <div className="flex flex-col gap-1">
                    <div
                      ref={passkeyWalletRow}
                      tabIndex={-1}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 outline-hidden"
                    >
                      <span className="text-sm text-muted-foreground">Your passkey wallet</span>
                      <Address value={passkeyWallet.address} kind="contract" label="your passkey wallet's address" />
                      <Button variant="ghost" onClick={makePasskeyWallet} loading={makingPasskey} disabled={busy}>
                        Make a new one
                      </Button>
                    </div>
                    {makingPasskey && <p className="text-sm text-pretty text-muted-foreground">{announcement}</p>}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        ref={passkeyButton}
                        variant="secondary"
                        onClick={makePasskeyWallet}
                        loading={makingPasskey}
                        disabled={busy || passkeyReady === false}
                      >
                        {!makingPasskey && <KeyRound aria-hidden className="size-4" />}
                        {newPasskey ? "Finish creating the wallet" : "Create a passkey wallet"}
                      </Button>
                      {makingPasskey && <span className="text-sm text-pretty text-muted-foreground">{announcement}</span>}
                    </div>
                    <p className="text-sm text-pretty text-muted-foreground">
                      Your device makes the passkey and keeps it. This demo pays the testnet fee to put the wallet on
                      Stellar, but only your passkey can sign for it.
                    </p>
                  </div>
                ))}
              {problem?.where === "passkey" && (
                <Alert tone={problem.calm ? "info" : "error"} title={problem.title}>
                  {problem.message}
                </Alert>
              )}
              {walletError && (
                <p id="wallet-error" className="text-sm text-destructive">
                  {walletError}
                </p>
              )}
              {problem?.where === "connect" && (
                <Alert
                  title={problem.title}
                  action={
                    <Button variant="secondary" onClick={connect}>
                      Try again
                    </Button>
                  }
                >
                  {problem.message}
                </Alert>
              )}
            </fieldset>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="amount" className="text-sm font-medium">
                Amount in euros
              </label>
              <div className="relative sm:max-w-64">
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
                >
                  €
                </span>
                <input
                  id="amount"
                  ref={amountInput}
                  name="amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="transaction-amount"
                  spellCheck={false}
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    if (amountError && parseEuroCents(event.target.value) !== null) setAmountError(null);
                  }}
                  onBlur={() => {
                    if (amount.trim() !== "" && parseEuroCents(amount) === null) setAmountError(AMOUNT_RULE);
                  }}
                  aria-invalid={amountError ? true : undefined}
                  aria-describedby={amountError ? "amount-error amount-help" : "amount-help"}
                  className={`h-10 w-full rounded-md border border-input bg-background pr-3 pl-7 font-mono text-sm tabular-nums aria-invalid:border-destructive ${focusRing}`}
                />
              </div>
              {amountError && (
                <p id="amount-error" className="text-sm text-destructive">
                  {amountError}
                </p>
              )}
              <p id="amount-help" className="text-sm text-pretty text-muted-foreground">
                {cents === null
                  ? `Demo money, up to ${formatWholeEuros(MAX_WITHDRAWAL_EUR)}. Above ${THRESHOLD}, you prove the wallet is yours.`
                  : proofRequired(cents)
                    ? `Above ${THRESHOLD}, so you'll prove the wallet is yours before Exchange A pays. Demo money only.`
                    : `${THRESHOLD} or less, so no proof is needed. Try €1,500 to see the proof. Demo money only.`}
              </p>
            </div>

            {problem?.where === "create" && <Alert title={problem.title}>{problem.message}</Alert>}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={step === "creating"} disabled={busy}>
                {cents === null ? "Withdraw" : `Withdraw ${formatEuros(centsToEuros(cents))}`}
              </Button>
              {step === "creating" && <span className="text-sm text-muted-foreground">{announcement}</span>}
            </div>
          </form>
        </section>
      ) : (
        <>
          <section aria-labelledby="summary-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2
                  id="summary-heading"
                  ref={summaryHeading}
                  tabIndex={-1}
                  className="font-display text-2xl leading-tight text-balance outline-hidden"
                >
                  Withdrawal of {formatEuros(withdrawal.amount)}
                </h2>
                <p className="text-sm text-muted-foreground">From Exchange A</p>
              </div>
              <StatusBadge status={withdrawal.status} />
            </div>

            <dl className="flex flex-col gap-3 text-sm">
              <Detail term="To">
                <span className="flex flex-wrap items-center gap-x-2">
                  <Address
                    value={withdrawal.destination}
                    kind={passkeyDestination ? "contract" : "account"}
                    label="wallet address"
                  />
                  <span className="text-muted-foreground">
                    {isDemo(withdrawal.destination)
                      ? "Ana's demo wallet"
                      : passkeyDestination
                        ? "Your passkey wallet"
                        : "Your wallet"}
                  </span>
                </span>
              </Detail>
              <Detail term="Pays">
                <span className="font-medium tabular-nums">
                  {formatAssetAmount(withdrawal.payout.amount, withdrawal.payout.asset)}
                </span>{" "}
                <span className="text-muted-foreground">
                  {withdrawal.payout.asset === "XLM"
                    ? `(test XLM at the demo rate of €${DEMO_EUR_PER_XLM} per XLM)`
                    : "(the demo euro, one to one)"}
                </span>
              </Detail>
              <Detail term="Transfer ID">
                <span className="font-mono break-all tabular-nums">{withdrawal.id}</span>
              </Detail>
            </dl>

            <ul className="flex flex-col gap-2 text-sm">
              <li className="flex gap-2">
                <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                <span className="text-pretty">
                  <span className="font-medium">Self-hosted wallet.</span> The Manifest registry links no exchange to
                  this address, so the EU&apos;s self-hosted wallet rule applies.
                </span>
              </li>
              <li className="flex gap-2">
                <Scale aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="text-pretty">
                  {withdrawal.proofRequired
                    ? `${formatEuros(withdrawal.amount)} is above ${THRESHOLD}, so Exchange A needs proof that this wallet is yours before it pays.`
                    : `${formatEuros(withdrawal.amount)} is ${THRESHOLD} or less, so no proof is needed.`}
                </span>
              </li>
              {withdrawal.payout.createsAccount && withdrawal.status !== "paid" && (
                <li className="flex gap-2">
                  <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="text-pretty">This wallet isn&apos;t on testnet yet. The payment will create it.</span>
                </li>
              )}
            </ul>
          </section>

          {withdrawal.proofRequired && (
            <section aria-labelledby="proof-heading" className={CARD}>
              <div className="flex flex-col gap-1">
                <h2 id="proof-heading" className="font-display text-2xl leading-tight text-balance">
                  Prove this wallet is yours
                </h2>
                <p className="text-sm text-pretty text-muted-foreground">
                  The wallet signs a challenge that names Exchange A, this withdrawal, the amount and the wallet. It
                  expires in {CHALLENGE_TTL_SECONDS / 60} minutes. Signing moves no funds.
                </p>
              </div>

              {withdrawal.proof ? (
                <div ref={proofResult} tabIndex={-1} className="flex gap-2 outline-hidden">
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                  {withdrawal.proof.method === "onchain" ? (
                    <div className="flex flex-col gap-1 text-sm">
                      <p className="text-pretty">
                        <span className="font-medium">Proved on Stellar.</span>{" "}
                        {passkeyDestination
                          ? "The wallet's own contract checked your passkey's signature, and the Manifest registry records the proof, so anyone can check it."
                          : "The Manifest registry records that this wallet signed the challenge, so anyone can check it."}
                      </p>
                      <div>
                        <TxLink hash={withdrawal.proof.txHash}>View the proof transaction</TxLink>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-pretty">
                      <span className="font-medium">Proved with a signed message.</span> Exchange A checked the
                      signature against the wallet&apos;s public key.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
                    <legend className="mb-3 text-sm font-medium">How to prove it</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <RadioCard
                        name="method"
                        checked={method === "onchain"}
                        disabled={!onchainPossible}
                        onChange={() => setChosenMethod("onchain")}
                        title="On Stellar (recommended)"
                      >
                        {passkeyDestination
                          ? "Your passkey signs an authorization, and the wallet's own contract checks it on Stellar. Exchange A records the proof in the Manifest registry and pays the fee."
                          : onchainPossible
                            ? "The wallet signs an authorization. Exchange A records it in the Manifest registry and pays the fee. Anyone can check it."
                            : "Needs the wallet to be on testnet already. Fund it with Friendbot first, or sign a message."}
                      </RadioCard>
                      <RadioCard
                        name="method"
                        checked={method === "message"}
                        disabled={passkeyDestination}
                        onChange={() => setChosenMethod("message")}
                        title="Signed message"
                      >
                        {passkeyDestination
                          ? "Not for a passkey wallet: it's a contract, with no key that could sign a message."
                          : "The wallet signs a short text. Free and off-chain, and only Exchange A checks it."}
                      </RadioCard>
                    </div>
                  </fieldset>

                  {problem?.where === "prove" && (
                    <Alert tone={problem.calm ? "info" : "error"} title={problem.title}>
                      {problem.message}
                    </Alert>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <Button onClick={prove} loading={PROVING.includes(step)} disabled={busy}>
                      {problem?.where === "prove" && !problem.calm ? "Try again" : "Prove this wallet is yours"}
                    </Button>
                    {PROVING.includes(step) && (
                      <span className="text-sm text-pretty text-muted-foreground">{announcement}</span>
                    )}
                  </div>
                </>
              )}

              {withdrawal.challenge && (
                <ChallengeDetails
                  issued={withdrawal.challenge}
                  method={withdrawal.proof?.method ?? method}
                  registryId={config.registryId}
                  passkey={passkeyDestination}
                  payloadHex={signedPayload?.nonce === withdrawal.challenge.nonce ? signedPayload.hex : null}
                />
              )}
            </section>
          )}

          {withdrawal.status !== "waiting_for_proof" && (
            <section aria-labelledby="payment-heading" className={CARD}>
              <h2 id="payment-heading" className="font-display text-2xl leading-tight text-balance">
                Payment
              </h2>
              {withdrawal.payment ? (
                <div className="flex gap-2">
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                  <div className="flex flex-col gap-1 text-sm">
                    <p className="text-pretty">
                      <span className="font-medium">Paid.</span> Exchange A sent{" "}
                      <span className="font-medium tabular-nums">
                        {formatAssetAmount(withdrawal.payout.amount, withdrawal.payout.asset)}
                      </span>{" "}
                      to the wallet.
                    </p>
                    <div>
                      <TxLink hash={withdrawal.payment.txHash}>View the payment</TxLink>
                    </div>
                    <p className="text-pretty text-muted-foreground">
                      {passkeyDestination
                        ? "It went through DEMOEUR's token contract. A contract call can't carry a memo, so Exchange A's record is what ties the payment to this withdrawal."
                        : "Its memo ID is the transfer ID, so Exchange A can match the payment to this withdrawal."}
                    </p>
                    <div>
                      <TextLink href={`/transfers/${withdrawal.id}`}>See every step, and re-check it against Stellar</TextLink>
                    </div>
                  </div>
                </div>
              ) : step === "paying" ? (
                <p className="flex items-center gap-2 text-sm">
                  <Loader2 aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
                  Exchange A is sending{" "}
                  {formatAssetAmount(withdrawal.payout.amount, withdrawal.payout.asset)}. This takes about 5 seconds…
                </p>
              ) : problem?.where === "pay" ? (
                <Alert
                  title={problem.title}
                  action={
                    <Button variant="secondary" onClick={() => pay(withdrawal.id)}>
                      Try again
                    </Button>
                  }
                >
                  {problem.message}
                </Alert>
              ) : (
                <div className="flex flex-col items-start gap-3">
                  <p className="text-sm text-muted-foreground">Exchange A hasn&apos;t sent this payment yet.</p>
                  <Button onClick={() => pay(withdrawal.id)} disabled={busy}>
                    Send the payment
                  </Button>
                </div>
              )}
            </section>
          )}

          <div>
            <Button variant={withdrawal.status === "paid" ? "secondary" : "ghost"} onClick={startOver} disabled={busy}>
              {withdrawal.status === "paid" ? "Start another withdrawal" : "Start over"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** For useSyncExternalStore, for a fact that doesn't change while the page is open. */
function subscribeToNothing(): () => void {
  return () => {};
}

/** What to tell the person while a step runs. */
function progressText(step: Step, wallet: WalletChoice): string {
  switch (step) {
    case "connecting":
      return "Waiting for your wallet…";
    case "passkey":
      return "Follow your device's prompt to make the passkey…";
    case "deploying":
      return "Putting your wallet on Stellar. This takes about 5 seconds…";
    case "creating":
      return "Checking the wallet against the Manifest registry…";
    case "challenge":
      return "Preparing the challenge…";
    case "signing":
      return wallet === "demo"
        ? "Signing with Ana's demo wallet…"
        : wallet === "passkey"
          ? "Waiting for your passkey. Follow your device's prompt."
          : "Waiting for your wallet. Approve the signature there.";
    case "submitting":
      return wallet === "passkey"
        ? "Sending the proof to Stellar, where your wallet's contract checks the passkey's signature. This takes about 5 seconds…"
        : "Sending the proof to Stellar. This takes about 5 seconds…";
    case "verifying":
      return "Checking the signature…";
    case "paying":
      return "Exchange A is sending the payment. This takes about 5 seconds…";
    case "idle":
      return "";
  }
}

/** A radio button with a title and a description, as a card that is all clickable. */
function RadioCard({
  name,
  checked,
  disabled = false,
  onChange,
  title,
  children,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-md border border-input bg-card p-4 transition-colors duration-150 ease-out-quart motion-reduce:transition-none hover:bg-muted/60 has-checked:border-accent has-checked:bg-accent/5 has-checked:ring-1 has-checked:ring-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background has-disabled:cursor-not-allowed has-disabled:opacity-60 has-disabled:hover:bg-card">
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="mt-0.5 size-4 shrink-0 accent-accent focus-visible:outline-hidden"
      />
      <span className="flex flex-col gap-1">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-sm text-pretty text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-dashed border-border pb-3 sm:flex-row sm:items-center sm:gap-4">
      <dt className="label-caps shrink-0 text-muted-foreground sm:w-28">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** The challenge's fields, its nonce and what the wallet signs, for anyone who wants to check. */
function ChallengeDetails({
  issued,
  method,
  registryId,
  passkey,
  payloadHex,
}: {
  issued: IssuedChallenge;
  method: ProofMethod;
  registryId: string;
  /** Whether a passkey wallet signs it. */
  passkey: boolean;
  /** The 32 bytes the passkey signed, in hex, once known. */
  payloadHex: string | null;
}) {
  const { challenge } = issued;
  // UTC, so the server and the browser render the same text.
  const expires = `${new Date(challenge.expires_at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return (
    <details className="group rounded-md border border-border bg-background/60">
      <summary
        className={`flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden ${focusRing}`}
      >
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quart group-open:rotate-90 motion-reduce:transition-none"
        />
        What the wallet signs
      </summary>
      <div className="flex flex-col gap-3 border-t border-dashed border-border px-4 py-4 text-sm">
        <dl className="flex flex-col gap-2">
          <Detail term="Exchange">
            <span className="font-mono">{challenge.exchange}</span>
          </Detail>
          <Detail term="Transfer ID">
            <span className="font-mono break-all">{challenge.transfer_id}</span>
          </Detail>
          <Detail term="Wallet">
            <span className="font-mono break-all">{challenge.owner}</span>
          </Detail>
          <Detail term="Amount">
            <span className="font-mono">
              {challenge.amount} {challenge.asset}
            </span>
          </Detail>
          <Detail term="Expires">{expires}</Detail>
          <Detail term="Nonce">
            <span className="font-mono break-all">{issued.nonce}</span>
          </Detail>
        </dl>
        <p className="text-pretty text-muted-foreground">
          The nonce is the SHA-256 hash of these fields as canonical JSON, so a signature fits this withdrawal and no
          other.
        </p>
        {method === "onchain" ? (
          <>
            <p className="flex flex-wrap items-center gap-x-1 text-pretty text-muted-foreground">
              The wallet authorizes <code className="font-mono text-foreground">prove_control(wallet, nonce)</code> on
              the Manifest registry <Address value={registryId} kind="contract" label="registry contract" />
            </p>
            {passkey && (
              <div className="flex flex-col gap-2">
                <p className="text-pretty text-muted-foreground">
                  Your passkey signs the SHA-256 hash of that authorization: the 32 bytes Stellar hands the
                  wallet&apos;s contract to check{payloadHex ? ":" : "."}
                </p>
                {payloadHex && (
                  <code className="block rounded-md bg-muted p-3 font-mono text-xs break-all">{payloadHex}</code>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground">The wallet signs this text (SEP-53):</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
              {issued.message}
            </pre>
          </div>
        )}
      </div>
    </details>
  );
}
