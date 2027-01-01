"use client";

// Payout proofs in the browser. A payer makes a request link that names the
// payee's wallet; the payee proves control of it, with prove_control sent
// from their own account or with a signed message; the payer checks the
// proof from the link alone, then pays with the payout ID as the memo ID,
// after looking on Stellar for an earlier payment that carries it.
// Everything here talks to Stellar directly: this app's server only serves
// the page.

import { Check, ChevronRight, Copy, Wallet, WandSparkles } from "lucide-react";
import { rpc, StrKey } from "@stellar/stellar-sdk";
import {
  AccountMissingError,
  bytesToHex,
  challengeMessage,
  challengeNonce,
  checkPayoutProof,
  createPayoutRequest,
  decodeSignature,
  encodePayoutRequest,
  findEarlierPayouts,
  payoutMemo,
  payoutOperation,
  proofTime,
  proveControlOperation,
  sendSigned,
  verifyChallengeSignature,
  type EarlierPayouts,
  type OwnershipChallenge,
  type PayoutProofCheck,
  type SubmittedTransaction,
} from "@manifest/sdk";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Address } from "@/components/address";
import { Alert } from "@/components/alert";
import { Button, focusRing } from "@/components/button";
import { CARD } from "@/components/card";
import { Fact, Facts } from "@/components/facts";
import { TxRef } from "@/components/tx-link";
import { formatAssetAmount, formatDateTime, truncateMiddle } from "@/lib/format";
import { looksLikeSecretKey } from "@/lib/stellar";
import {
  fundWithFriendbot,
  makeThrowawayWallet,
  noThrowaways,
  subscribeToThrowaways,
  throwawayAddresses,
  throwawaySignMessage,
  throwawaySignTransaction,
  throwawaySupported,
} from "@/lib/throwaway";
import { connectWallet, errorText, isUserRejection, walletSignMessage, walletSignTransaction } from "@/lib/wallet";

/** The request and signature in the page's link, read on the server. */
export type Opened =
  | { request: OwnershipChallenge; signature: string | null; unreadableSignature: boolean }
  | { invalid: true }
  | null;

type Method = "onchain" | "message";

const EXPIRIES = [
  { seconds: 3600, label: "1 hour" },
  { seconds: 86_400, label: "1 day" },
  { seconds: 604_800, label: "7 days" },
] as const;

/** The search for payments of this payout already on Stellar. */
type Earlier = { status: "looking" } | { status: "done"; found: EarlierPayouts } | { status: "failed"; message: string };

type Step = "idle" | "payeeWallet" | "connecting" | "proving" | "funding" | "checking" | "payerWallet" | "paying";

interface Problem {
  /** The part of the page it belongs to. */
  where: "form" | "prove" | "check" | "payer" | "pay";
  title: string;
  message: ReactNode;
  /** A choice the person made, such as cancelling in the wallet: shown calmly, not as an error. */
  calm?: boolean;
  /** For a payee whose wallet isn't on testnet yet: offer Friendbot. */
  fund?: string;
}

/** Signs for one wallet: its key in this tab, or the wallet app. */
interface Signer {
  signTransaction(transactionXdr: string): Promise<string>;
  signMessage(message: string): Promise<string>;
}

const PAYER_ID_RULE = "Use 1 to 32 letters, digits or underscores, such as demo_prize_fund.";
const AMOUNT_RULE = "Enter an amount of XLM above 0, with at most 7 decimals.";
const INPUT = `h-10 w-full rounded-md border border-input bg-background px-3 font-mono text-sm aria-invalid:border-destructive ${focusRing}`;

export function PayoutFlow({
  registryId,
  networkPassphrase,
  rpcUrl,
  horizonUrl,
  opened,
}: {
  registryId: string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  opened: Opened;
}) {
  const server = useMemo(() => new rpc.Server(rpcUrl), [rpcUrl]);
  const testnet = throwawaySupported(networkPassphrase);
  const linked = opened !== null && "request" in opened ? opened : null;

  // The request, and the payee's signature once there is one.
  const [request, setRequest] = useState<OwnershipChallenge | null>(linked?.request ?? null);
  const [signature, setSignature] = useState<string | null>(linked?.signature ?? null);
  const [notice, setNotice] = useState<"invalid" | "unreadableSignature" | null>(
    opened !== null && "invalid" in opened ? "invalid" : linked?.unreadableSignature ? "unreadableSignature" : null,
  );

  // The form.
  const [payer, setPayer] = useState("demo_prize_fund");
  const [owner, setOwner] = useState("");
  const [amount, setAmount] = useState("100");
  const [expiry, setExpiry] = useState<number>(86_400);
  const [errors, setErrors] = useState<{ payer?: string; owner?: string; amount?: string }>({});

  // The payee's side.
  const [method, setMethod] = useState<Method>("onchain");
  const [payeeWallet, setPayeeWallet] = useState<string | null>(null);
  const [proofTx, setProofTx] = useState<SubmittedTransaction | null>(null);

  // The payer's side.
  const [result, setResult] = useState<PayoutProofCheck | null>(null);
  const [payerWallet, setPayerWallet] = useState<string | null>(null);
  const [payment, setPayment] = useState<(SubmittedTransaction & { opensAccount: boolean }) | null>(null);
  // Payments of this payout already on Stellar, so the payer doesn't pay it twice.
  const [earlier, setEarlier] = useState<Earlier | null>(null);
  const searches = useRef(0);

  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<Problem | null>(null);
  const busy = step !== "idle";

  // Facts only the browser knows; the server renders none.
  const throwaways = useSyncExternalStore(subscribeToThrowaways, throwawayAddresses, () => noThrowaways);
  const origin = useSyncExternalStore(subscribeToNothing, () => window.location.origin, () => "");

  // When the element with focus goes away, focus moves to what replaced it.
  const focusNext = useRef<"request" | "form" | "proof" | "result" | "earlier" | "payment" | null>(null);
  const requestHeading = useRef<HTMLHeadingElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const proofResult = useRef<HTMLDivElement>(null);
  const checkResult = useRef<HTMLDivElement>(null);
  const earlierResult = useRef<HTMLDivElement>(null);
  const paymentResult = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (target === null) return;
    focusNext.current = null;
    const targets = {
      request: requestHeading,
      form: formHeading,
      proof: proofResult,
      result: checkResult,
      earlier: earlierResult,
      payment: paymentResult,
    };
    targets[target].current?.focus();
  });

  const encoded = request ? encodePayoutRequest(request) : null;
  const requestLink = encoded ? `${origin}/payouts?request=${encoded}` : "";
  const proofLink = encoded && signature ? `${requestLink}&signature=${signature}` : "";

  /** Shows the request, or the form, in the address bar, so a reload or a shared link opens the same thing. */
  function showInUrl(text: string | null, signed: string | null) {
    const query = text ? `?request=${text}${signed ? `&signature=${signed}` : ""}` : "";
    window.history.replaceState(null, "", `${window.location.pathname}${query}`);
  }

  function signerFor(address: string): Signer {
    if (throwaways.includes(address)) {
      return {
        signTransaction: (xdr) => throwawaySignTransaction(networkPassphrase, address, xdr),
        signMessage: (message) => throwawaySignMessage(address, message),
      };
    }
    return {
      signTransaction: (xdr) => walletSignTransaction(networkPassphrase, address, xdr),
      signMessage: (message) => walletSignMessage(networkPassphrase, address, message),
    };
  }

  // ---- The payer's form ----

  async function makePayeeWallet() {
    if (busy) return;
    setProblem(null);
    setStep("payeeWallet");
    try {
      setOwner(await makeThrowawayWallet(networkPassphrase));
      setErrors((current) => ({ ...current, owner: undefined }));
    } catch (error) {
      setProblem({ where: "form", title: "Couldn't make the wallet", message: errorText(error) });
    } finally {
      setStep("idle");
    }
  }

  async function connectPayee() {
    if (busy) return;
    setProblem(null);
    setStep("connecting");
    try {
      const address = await connectWallet(networkPassphrase);
      setOwner(address);
      setPayeeWallet(address);
      setErrors((current) => ({ ...current, owner: undefined }));
    } catch (error) {
      if (!isUserRejection(error)) {
        setProblem({ where: "form", title: "Couldn't connect the wallet", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const found = {
      payer: /^[A-Za-z0-9_]{1,32}$/.test(payer) ? undefined : PAYER_ID_RULE,
      owner: ownerError(owner.trim()),
      amount: /^(0|[1-9]\d{0,17})(\.\d{1,7})?$/.test(amount.trim()) && /[1-9]/.test(amount) ? undefined : AMOUNT_RULE,
    };
    setErrors(found);
    const first = (["payer", "owner", "amount"] as const).find((field) => found[field]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    try {
      const made = createPayoutRequest({
        payer,
        owner: owner.trim(),
        amount: amount.trim(),
        expiresAt: Math.floor(Date.now() / 1000) + expiry,
      });
      showInUrl(encodePayoutRequest(made), null);
      focusNext.current = "request";
      setRequest(made);
      setSignature(null);
      setNotice(null);
      setProblem(null);
    } catch (error) {
      setProblem({ where: "form", title: "Couldn't make the request", message: errorText(error) });
    }
  }

  function startOver() {
    showInUrl(null, null);
    focusNext.current = "form";
    setRequest(null);
    setSignature(null);
    setNotice(null);
    setProofTx(null);
    setResult(null);
    setPayment(null);
    searches.current += 1;
    setEarlier(null);
    setProblem(null);
  }

  // ---- The payee's side ----

  /** The payee's signer, after checking that it's the wallet the request names. */
  async function payeeSigner(wallet: string): Promise<Signer> {
    if (throwaways.includes(wallet)) return signerFor(wallet);
    let address = payeeWallet;
    if (address !== wallet) {
      address = await connectWallet(networkPassphrase);
      setPayeeWallet(address);
    }
    if (address !== wallet) {
      throw new Error(
        `This request is for ${truncateMiddle(wallet)}, but your wallet is on ${truncateMiddle(address)}. ` +
          "Switch to that account in your wallet, then try again.",
      );
    }
    return signerFor(wallet);
  }

  async function prove() {
    if (!request || busy) return;
    const how = method;
    setProblem(null);
    if (Date.now() / 1000 >= request.expires_at) {
      setProblem({
        where: "prove",
        title: "This request has expired",
        message: "A proof counts only before the request expires. Ask the payer for a new one.",
      });
      return;
    }
    setStep("proving");
    const nonce = challengeNonce(request);
    try {
      const signer = await payeeSigner(request.owner);
      if (how === "onchain") {
        // A proof already on Stellar counts: sending another would fail.
        if ((await proofTime(server, registryId, request.owner, nonce)) === null) {
          setProofTx(
            await sendSigned({
              server,
              source: request.owner,
              networkPassphrase,
              operations: [proveControlOperation(registryId, request.owner, nonce)],
              sign: signer.signTransaction,
            }),
          );
        }
        focusNext.current = "proof";
        showCheck(request, await checkPayoutProof({ server, registryId, challenge: request }));
      } else {
        const signed = decodeSignature(await signer.signMessage(challengeMessage(request)));
        if (!signed) throw new Error("The wallet returned a signature this page can't read. Try another wallet.");
        const hex = bytesToHex(signed.bytes);
        if (!verifyChallengeSignature({ challenge: request, signature: hex }).ok) {
          throw new Error("The wallet signed with another account. Switch to the account the request names.");
        }
        showInUrl(encodePayoutRequest(request), hex);
        focusNext.current = "proof";
        setSignature(hex);
        showCheck(request, await checkPayoutProof({ server, registryId, challenge: request, signature: hex }));
      }
    } catch (error) {
      if (error instanceof AccountMissingError) {
        setProblem({
          where: "prove",
          title: "This wallet isn't on testnet yet",
          message:
            "An on-chain proof is a transaction from the wallet, so the wallet pays its small fee. Fund it with Friendbot's test XLM, or sign a message instead, which is free.",
          fund: testnet ? request.owner : undefined,
        });
      } else if (isUserRejection(error)) {
        setProblem({
          where: "prove",
          calm: true,
          title: "You cancelled the signature",
          message: "Nothing was signed or sent. Prove the wallet when you're ready.",
        });
      } else if (how === "onchain" && (await proofTime(server, registryId, request.owner, nonce).catch(() => null))) {
        // Another tab, or a retry, got the proof there first.
        focusNext.current = "proof";
        showCheck(request, await checkPayoutProof({ server, registryId, challenge: request }).catch(() => null));
      } else {
        setProblem({ where: "prove", title: "The proof didn't go through", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  async function fundPayee(address: string) {
    if (busy) return;
    setStep("funding");
    try {
      await fundWithFriendbot(networkPassphrase, address);
      setProblem(null);
    } catch (error) {
      setProblem({ where: "prove", title: "Friendbot didn't fund the wallet", message: errorText(error) });
    } finally {
      setStep("idle");
    }
  }

  // ---- The payer's side ----

  /** Shows a check's verdict. A proof that checks out starts the search for earlier payments. */
  function showCheck(challenge: OwnershipChallenge, checked: PayoutProofCheck | null) {
    setResult(checked);
    if (checked?.ok) void searchEarlier(challenge);
  }

  /** Looks on Stellar for payments of this payout. Only the latest search's answer shows. */
  async function searchEarlier(challenge: OwnershipChallenge) {
    const search = (searches.current += 1);
    setEarlier({ status: "looking" });
    let answer: Earlier;
    try {
      answer = { status: "done", found: await findEarlierPayouts({ horizonUrl, challenge }) };
    } catch (error) {
      answer = { status: "failed", message: errorText(error) };
    }
    if (search === searches.current) setEarlier(answer);
  }

  async function check() {
    if (!request || busy) return;
    setProblem(null);
    setStep("checking");
    try {
      focusNext.current = "result";
      showCheck(request, await checkPayoutProof({ server, registryId, challenge: request, signature: signature ?? undefined }));
    } catch (error) {
      focusNext.current = null;
      setProblem({ where: "check", title: "Couldn't check the proof", message: errorText(error) });
    } finally {
      setStep("idle");
    }
  }

  async function makePayerWallet() {
    if (busy) return;
    setProblem(null);
    setStep("payerWallet");
    try {
      setPayerWallet(await makeThrowawayWallet(networkPassphrase));
    } catch (error) {
      setProblem({ where: "payer", title: "Couldn't make the wallet", message: errorText(error) });
    } finally {
      setStep("idle");
    }
  }

  async function connectPayer() {
    if (busy) return;
    setProblem(null);
    setStep("connecting");
    try {
      setPayerWallet(await connectWallet(networkPassphrase));
    } catch (error) {
      if (!isUserRejection(error)) {
        setProblem({ where: "payer", title: "Couldn't connect the wallet", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  async function pay() {
    if (!request || !payerWallet || busy) return;
    setProblem(null);
    if (payerWallet === request.owner) {
      setProblem({
        where: "pay",
        title: "That's the payee's own wallet",
        message: "The payer pays from another wallet. Make a throwaway payer wallet, or connect another account.",
      });
      return;
    }
    setStep("paying");
    try {
      // Look again right before paying: a payment may have landed since the
      // last look. Payments already shown stop nothing: the warning named
      // them, and the button said "again". After a failed search, the button
      // said "without the check".
      if (earlier?.status !== "failed") {
        const shown = new Set(earlier?.status === "done" ? earlier.found.payouts.map((p) => p.hash) : []);
        searches.current += 1;
        let latest: EarlierPayouts;
        try {
          latest = await findEarlierPayouts({ horizonUrl, challenge: request });
        } catch (error) {
          focusNext.current = "earlier";
          setEarlier({ status: "failed", message: errorText(error) });
          return;
        }
        setEarlier({ status: "done", found: latest });
        if (latest.payouts.some((p) => !shown.has(p.hash))) {
          focusNext.current = "earlier";
          return;
        }
      }
      const { operation, opensAccount } = await payoutOperation(server, request);
      const sent = await sendSigned({
        server,
        source: payerWallet,
        networkPassphrase,
        operations: [operation],
        memo: payoutMemo(request),
        sign: signerFor(payerWallet).signTransaction,
      });
      focusNext.current = "payment";
      setPayment({ ...sent, opensAccount });
    } catch (error) {
      if (error instanceof AccountMissingError) {
        setProblem({
          where: "pay",
          title: "The payer wallet isn't on testnet yet",
          message: "Fund it with Friendbot's test XLM first, or make a throwaway payer wallet.",
        });
      } else if (isUserRejection(error)) {
        setProblem({ where: "pay", calm: true, title: "You cancelled the payment", message: "Nothing was sent." });
      } else {
        setProblem({ where: "pay", title: "The payment didn't go through", message: errorText(error) });
      }
    } finally {
      setStep("idle");
    }
  }

  const announcement = progressText(step);
  const payeeHere = request !== null && throwaways.includes(request.owner);
  const otherThrowaway = request ? (throwaways.find((address) => address !== request.owner) ?? null) : null;
  const proved = result?.ok === true;
  const onchainProof = result?.ok === true && result.method === "onchain";
  const paidBefore = earlier?.status === "done" && earlier.found.payouts.length > 0;

  return (
    <div className="flex flex-col gap-6">
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {notice === "invalid" && (
        <Alert tone="info" title="This link holds no payout request">
          It may have been cut short when it was copied. Ask the payer for the link again, or make a new request below.
        </Alert>
      )}

      {request === null ? (
        <section aria-labelledby="form-heading" className={CARD}>
          <div className="flex flex-col gap-1">
            <h2 id="form-heading" ref={formHeading} tabIndex={-1} className="font-display text-2xl leading-tight text-balance outline-hidden">
              Ask for proof before you pay
            </h2>
            <p className="text-sm text-pretty text-muted-foreground">
              You&apos;re the payer. Name the wallet you were given and the payout. You get a link to send the payee.
            </p>
          </div>

          <form onSubmit={create} noValidate className="flex flex-col gap-6">
            <Field id="payer" label="Payer ID" error={errors.payer} help="Who asks and pays, as the payee will see it.">
              <input
                id="payer"
                name="payer"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={payer}
                onChange={(event) => setPayer(event.target.value)}
                aria-invalid={errors.payer ? true : undefined}
                aria-describedby={errors.payer ? "payer-error payer-help" : "payer-help"}
                className={INPUT}
              />
            </Field>

            <Field
              id="owner"
              label="Payee's wallet"
              error={errors.owner}
              help="The address the payee gave you: a normal Stellar account, starting with G."
            >
              <input
                id="owner"
                name="owner"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="G…"
                value={owner}
                onChange={(event) => setOwner(event.target.value)}
                aria-invalid={errors.owner ? true : undefined}
                aria-describedby={errors.owner ? "owner-error owner-help" : "owner-help"}
                className={INPUT}
              />
              <div className="flex flex-wrap gap-2 pt-1">
                {testnet && (
                  <Button variant="secondary" onClick={makePayeeWallet} loading={step === "payeeWallet"} disabled={busy}>
                    {step !== "payeeWallet" && <WandSparkles aria-hidden className="size-4" />}
                    Make a throwaway testnet wallet
                  </Button>
                )}
                <Button variant="ghost" onClick={connectPayee} loading={step === "connecting"} disabled={busy}>
                  {step !== "connecting" && <Wallet aria-hidden className="size-4" />}
                  Use my wallet
                </Button>
              </div>
              {testnet && (
                <p className="text-sm text-pretty text-muted-foreground">
                  A throwaway wallet gets test XLM from Friendbot, and its key stays in this tab, so you can play both
                  sides here. A real payee proves from their own wallet.
                </p>
              )}
            </Field>

            <Field id="amount" label="Amount in XLM" error={errors.amount} help="Test XLM. A throwaway payer wallet holds 10,000.">
              <input
                id="amount"
                name="amount"
                type="text"
                inputMode="decimal"
                autoComplete="transaction-amount"
                spellCheck={false}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                aria-invalid={errors.amount ? true : undefined}
                aria-describedby={errors.amount ? "amount-error amount-help" : "amount-help"}
                className={`${INPUT} tabular-nums sm:max-w-64`}
              />
            </Field>

            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">The request expires in</legend>
              <div className="flex flex-wrap gap-2">
                {EXPIRIES.map(({ seconds, label }) => (
                  <label
                    key={seconds}
                    className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-input px-3 text-sm has-checked:border-accent has-checked:bg-accent/5 has-checked:ring-1 has-checked:ring-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background"
                  >
                    <input
                      type="radio"
                      name="expiry"
                      checked={expiry === seconds}
                      onChange={() => setExpiry(seconds)}
                      className="size-4 accent-accent focus-visible:outline-hidden"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            {problem?.where === "form" && <Alert title={problem.title}>{problem.message}</Alert>}

            <div>
              <Button type="submit" disabled={busy}>
                Make the request
              </Button>
            </div>
          </form>
        </section>
      ) : (
        <>
          <section aria-labelledby="request-heading" className={CARD}>
            <div className="flex flex-col gap-1">
              <h2 id="request-heading" ref={requestHeading} tabIndex={-1} className="font-display text-2xl leading-tight text-balance outline-hidden">
                Payout of {formatAssetAmount(request.amount, "XLM")}
              </h2>
              <p className="text-sm text-muted-foreground">
                From <span className="font-mono">{request.exchange}</span>
              </p>
            </div>
            <Facts>
              <Fact term="To the wallet">
                <Address value={request.owner} label="payee's wallet address" />
              </Fact>
              <Fact term="Payout ID">
                <span className="font-mono break-all tabular-nums">{request.transfer_id}</span>
              </Fact>
              <Fact term="Expires">{expiresText(request)}</Fact>
            </Facts>
            <LinkBox
              id="request-link"
              label="Request link"
              help="Send this link to the payee. It holds no secret: anyone with it can check the proof."
              value={requestLink}
            />
            <RequestDetails request={request} registryId={registryId} />
          </section>

          <section aria-labelledby="payee-heading" className={CARD}>
            <div className="flex flex-col gap-1">
              <h2 id="payee-heading" className="font-display text-2xl leading-tight text-balance">
                1. The payee proves the wallet is theirs
              </h2>
              <p className="text-sm text-pretty text-muted-foreground">
                The payee opens the link and signs with the wallet it names. Signing moves no funds.
              </p>
            </div>

            {proofTx || signature || onchainProof ? (
              <div ref={proofResult} tabIndex={-1} className="flex gap-2 outline-hidden">
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm">
                  {proofTx ? (
                    <>
                      <p className="text-pretty">
                        <span className="font-medium">Proved on Stellar.</span> The wallet sent{" "}
                        <code className="font-mono">prove_control</code> to the Manifest registry and paid its fee.
                      </p>
                      <TxRef hash={proofTx.hash} label="Proof" ledger={proofTx.ledger} />
                    </>
                  ) : onchainProof ? (
                    <p className="text-pretty">
                      <span className="font-medium">Proved on Stellar.</span> The Manifest registry holds this
                      wallet&apos;s proof for this request.
                    </p>
                  ) : (
                    <>
                      <p className="text-pretty">
                        <span className="font-medium">Signed.</span> Send this link back to the payer. It holds the
                        signature, which only the payer&apos;s check needs.
                      </p>
                      <LinkBox id="proof-link" label="Link with the signature" value={proofLink} />
                    </>
                  )}
                </div>
              </div>
            ) : (
              <>
                <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
                  <legend className="mb-3 text-sm font-medium">How to prove it</legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <RadioCard
                      name="method"
                      checked={method === "onchain"}
                      onChange={() => setMethod("onchain")}
                      title="On Stellar (recommended)"
                    >
                      The wallet sends <code className="font-mono">prove_control</code> to the Manifest registry and
                      pays a fee of about 0.1 test XLM. The payer finds the proof from the link alone.
                    </RadioCard>
                    <RadioCard
                      name="method"
                      checked={method === "message"}
                      onChange={() => setMethod("message")}
                      title="Signed message"
                    >
                      The wallet signs a short text. Free and off-chain, but you send the payer a link back.
                    </RadioCard>
                  </div>
                </fieldset>

                <p className="text-sm text-pretty text-muted-foreground">
                  {payeeHere
                    ? "This tab holds this throwaway wallet's key, so it signs here."
                    : `Your wallet app signs. Use the account ${truncateMiddle(request.owner)}.`}
                </p>

                {problem?.where === "prove" && (
                  <Alert
                    tone={problem.calm ? "info" : "error"}
                    title={problem.title}
                    action={
                      problem.fund && (
                        <Button variant="secondary" onClick={() => fundPayee(problem.fund!)} loading={step === "funding"}>
                          Fund it with Friendbot
                        </Button>
                      )
                    }
                  >
                    {problem.message}
                  </Alert>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={prove} loading={step === "proving"} disabled={busy}>
                    {problem?.where === "prove" && !problem.calm ? "Try again" : "Prove this wallet is yours"}
                  </Button>
                  {step === "proving" && (
                    <span className="text-sm text-pretty text-muted-foreground">{announcement}</span>
                  )}
                </div>
              </>
            )}
          </section>

          <section aria-labelledby="payer-heading" className={CARD}>
            <div className="flex flex-col gap-1">
              <h2 id="payer-heading" className="font-display text-2xl leading-tight text-balance">
                2. The payer checks, then pays
              </h2>
              <p className="text-sm text-pretty text-muted-foreground">
                {signature
                  ? "The check verifies the payee's signature against the wallet's public key, here in the browser."
                  : "The check asks the Manifest registry on Stellar for a proof of this request, made before it expired."}
              </p>
            </div>

            {notice === "unreadableSignature" && (
              <Alert tone="info" title="The signature in this link can't be read">
                It may have been cut short when it was copied. The check below looks for a proof on Stellar instead.
              </Alert>
            )}

            <div ref={checkResult} tabIndex={-1} className="outline-hidden">
              {result && <CheckResult result={result} />}
            </div>

            {problem?.where === "check" && <Alert title={problem.title}>{problem.message}</Alert>}

            {!payment && (
              <div className="flex flex-wrap items-center gap-3">
                <Button variant={proved ? "secondary" : "primary"} onClick={check} loading={step === "checking"} disabled={busy}>
                  {result ? "Check again" : "Check the proof"}
                </Button>
                {step === "checking" && <span className="text-sm text-muted-foreground">{announcement}</span>}
              </div>
            )}

            {proved && (
              <div className="flex flex-col gap-4 border-t border-border pt-5">
                {payment ? (
                  <div ref={paymentResult} tabIndex={-1} className="flex gap-2 outline-hidden">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                    <div className="flex min-w-0 flex-col gap-1 text-sm">
                      <p className="text-pretty">
                        <span className="font-medium">Paid.</span>{" "}
                        {formatAssetAmount(request.amount, "XLM")} went to the payee&apos;s wallet
                        {payment.opensAccount ? ", which the payment put on testnet" : ""}. Its memo ID is the payout
                        ID, so the payer&apos;s books can match it.
                      </p>
                      <TxRef hash={payment.hash} label="Payment" ledger={payment.ledger} />
                    </div>
                  </div>
                ) : (
                  <>
                    <div ref={earlierResult} tabIndex={-1} className="outline-hidden">
                      {earlier && (
                        <EarlierPayments
                          earlier={earlier}
                          amount={request.amount}
                          payerWallet={payerWallet}
                          onSearchAgain={() => {
                            // The button goes away while it looks: focus moves to what replaces it.
                            focusNext.current = "earlier";
                            void searchEarlier(request);
                          }}
                          busy={busy}
                        />
                      )}
                    </div>
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium">Pay from</p>
                      {payerWallet ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Address value={payerWallet} label="payer's wallet address" />
                          <span className="text-sm text-muted-foreground">
                            {throwaways.includes(payerWallet) ? "Throwaway payer wallet" : "Your wallet"}
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {testnet && (
                            <Button
                              variant="secondary"
                              onClick={makePayerWallet}
                              loading={step === "payerWallet"}
                              disabled={busy}
                            >
                              {step !== "payerWallet" && <WandSparkles aria-hidden className="size-4" />}
                              Make a throwaway payer wallet
                            </Button>
                          )}
                          {otherThrowaway && (
                            <Button variant="secondary" onClick={() => setPayerWallet(otherThrowaway)} disabled={busy}>
                              Use throwaway {truncateMiddle(otherThrowaway)}
                            </Button>
                          )}
                          <Button variant="ghost" onClick={connectPayer} loading={step === "connecting"} disabled={busy}>
                            {step !== "connecting" && <Wallet aria-hidden className="size-4" />}
                            Connect wallet
                          </Button>
                        </div>
                      )}
                    </div>
                    {problem?.where === "payer" && <Alert title={problem.title}>{problem.message}</Alert>}
                    {problem?.where === "pay" && (
                      <Alert tone={problem.calm ? "info" : "error"} title={problem.title}>
                        {problem.message}
                      </Alert>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        variant={paidBefore ? "secondary" : "primary"}
                        onClick={pay}
                        loading={step === "paying"}
                        disabled={busy || !payerWallet || earlier?.status === "looking"}
                      >
                        Pay {formatAssetAmount(request.amount, "XLM")}
                        {paidBefore ? " again" : earlier?.status === "failed" ? " without the check" : ""}
                      </Button>
                      {step === "paying" && (
                        <span className="text-sm text-pretty text-muted-foreground">{announcement}</span>
                      )}
                    </div>
                    <p className="text-sm text-pretty text-muted-foreground">
                      Right before paying, the page looks on Stellar again for a payment that carries this
                      payout&apos;s ID.
                    </p>
                  </>
                )}
              </div>
            )}
          </section>

          <div>
            <Button variant={payment ? "secondary" : "ghost"} onClick={startOver} disabled={busy}>
              Make a new request
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Why a payee address can't be used, or undefined when it can. */
function ownerError(value: string): string | undefined {
  if (value === "") return "Enter the payee's wallet address, or make a throwaway one.";
  if (looksLikeSecretKey(value)) return "That's a secret key: never share it. Enter the wallet's address, which starts with G.";
  if (StrKey.isValidContract(value)) {
    return "This is a contract wallet. Payout proofs need a normal account (G…), which can sign for itself.";
  }
  if (!StrKey.isValidEd25519PublicKey(value)) return "Enter a Stellar address: G followed by 55 letters and digits.";
  return undefined;
}

/** UTC, so the server and the browser render the same text. */
function expiresText(request: OwnershipChallenge): string {
  return formatDateTime(new Date(request.expires_at * 1000).toISOString());
}

function subscribeToNothing(): () => void {
  return () => {};
}

function progressText(step: Step): string {
  switch (step) {
    case "payeeWallet":
    case "payerWallet":
      return "Making the wallet and funding it with Friendbot…";
    case "connecting":
      return "Waiting for your wallet…";
    case "proving":
      return "Waiting for the signature, then sending the proof. This takes about 5 seconds…";
    case "funding":
      return "Funding the wallet with Friendbot…";
    case "checking":
      return "Checking the proof…";
    case "paying":
      return "Looking for an earlier payment, then sending this one. This takes about 5 seconds…";
    case "idle":
      return "";
  }
}

/** The search for payments of this payout already on Stellar: looking, none, some, or failed. */
function EarlierPayments({
  earlier,
  amount,
  payerWallet,
  onSearchAgain,
  busy,
}: {
  earlier: Earlier;
  amount: string;
  payerWallet: string | null;
  onSearchAgain: () => void;
  busy: boolean;
}) {
  if (earlier.status === "looking") {
    return (
      <p role="status" className="text-sm text-pretty text-muted-foreground">
        Looking on Stellar for an earlier payment of this payout…
      </p>
    );
  }
  if (earlier.status === "failed") {
    return (
      <Alert
        title="Couldn't look for an earlier payment"
        action={
          <Button variant="secondary" onClick={onSearchAgain} disabled={busy}>
            Look again
          </Button>
        }
      >
        {earlier.message} Look again before paying, or pay without the check.
      </Alert>
    );
  }
  const { payouts, complete } = earlier.found;
  if (payouts.length === 0) {
    return (
      <div role="status" className="flex gap-2 text-sm">
        <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <p className="text-pretty">
          <span className="font-medium">Not paid yet.</span>{" "}
          {complete
            ? "No payment to the payee's wallet on Stellar carries this payout's ID."
            : "None of the latest 1,000 payments to the payee's wallet on Stellar carries this payout's ID."}
        </p>
      </div>
    );
  }
  return (
    <Alert
      title={
        payouts.length === 1
          ? "This payout has a payment on Stellar already"
          : `This payout has ${payouts.length} payments on Stellar already`
      }
    >
      <ul className="mt-1 flex flex-col gap-3">
        {payouts.map((payout) => (
          <li key={payout.hash} className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-x-1.5">
              {formatAssetAmount(payout.amount, "XLM")} on {formatDateTime(payout.at)}, from{" "}
              {payout.from === payerWallet ? (
                "the wallet you're paying from"
              ) : (
                <Address value={payout.from} label="paying wallet's address" />
              )}
              {payout.opensAccount && <span>, which opened the payee&apos;s wallet</span>}
            </span>
            <TxRef hash={payout.hash} label="Payment" />
          </li>
        ))}
      </ul>
      <p className="mt-3">
        {payouts.length === 1 ? "Its memo ID is" : "Each one's memo ID is"} this payout&apos;s ID. Paying again sends
        another {formatAssetAmount(amount, "XLM")}.
      </p>
    </Alert>
  );
}

function CheckResult({ result }: { result: PayoutProofCheck }) {
  if (result.ok) {
    return (
      <div className="flex gap-2 text-sm">
        <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <p className="text-pretty">
          {result.method === "onchain" ? (
            <>
              <span className="font-medium">Proved on Stellar</span> at{" "}
              {formatDateTime(new Date(result.provedAt * 1000).toISOString())}, before the request expired. The
              payee controls this wallet.
            </>
          ) : (
            <>
              <span className="font-medium">The signature is the payee&apos;s</span>, for this request. The payee
              controls this wallet.
            </>
          )}
        </p>
      </div>
    );
  }
  const { title, message, calm } = {
    no_proof: {
      title: "No proof yet",
      message: "The registry holds no proof for this request. Send the payee the link, then check again.",
      calm: true,
    },
    too_late: {
      title: "The proof came too late",
      message: "It landed after the request expired, so it doesn't count. Make a new request.",
      calm: false,
    },
    expired: {
      title: "The request has expired",
      message: "A signed message counts only before the request expires. Make a new request.",
      calm: false,
    },
    bad_signature: {
      title: "The signature doesn't match",
      message: "It isn't the payee wallet's signature for this request. Ask the payee to sign again.",
      calm: false,
    },
    not_a_normal_account: {
      title: "This wallet can't sign a message",
      message: "It's a contract wallet. Ask for a proof on Stellar instead.",
      calm: false,
    },
  }[result.reason];
  return (
    <Alert tone={calm ? "info" : "error"} title={title}>
      {message}
    </Alert>
  );
}

function Field({
  id,
  label,
  error,
  help,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  help: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p id={`${id}-help`} className="text-sm text-pretty text-muted-foreground">
        {help}
      </p>
    </div>
  );
}

/** A link to send, in a read-only field with a copy button. */
function LinkBox({ id, label, help, value }: { id: string; label: string; help?: string; value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // The clipboard can be blocked; the link stays selectable in the field.
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          aria-describedby={help ? `${id}-help` : undefined}
          className={`${INPUT} min-w-0 flex-1 text-xs text-muted-foreground`}
        />
        <Button variant="secondary" onClick={copy} disabled={value === ""}>
          {copied ? <Check aria-hidden className="size-4 text-success" /> : <Copy aria-hidden className="size-4" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {help && (
        <p id={`${id}-help`} className="text-sm text-pretty text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

/** The request's six fields, its nonce and what the payee signs, for anyone who wants to check. */
function RequestDetails({ request, registryId }: { request: OwnershipChallenge; registryId: string }) {
  return (
    <details className="group rounded-md border border-border bg-background/60">
      <summary
        className={`flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden ${focusRing}`}
      >
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quart group-open:rotate-90 motion-reduce:transition-none"
        />
        What the payee signs
      </summary>
      <div className="flex flex-col gap-3 border-t border-dashed border-border px-4 py-4 text-sm">
        <p className="text-pretty text-muted-foreground">
          The request is a Manifest ownership challenge, with the payer&apos;s ID where an exchange&apos;s would be and
          the payout ID as its transfer ID. Its nonce is the SHA-256 hash of the six fields as canonical JSON:
        </p>
        <code className="block rounded-md bg-muted p-3 font-mono text-xs break-all">
          {bytesToHex(challengeNonce(request))}
        </code>
        <p className="flex flex-wrap items-center gap-x-1 text-pretty text-muted-foreground">
          On Stellar, the wallet calls <code className="font-mono text-foreground">prove_control(wallet, nonce)</code> on
          the registry <Address value={registryId} kind="contract" label="registry contract" />
        </p>
        <p className="text-muted-foreground">As a message, the wallet signs this text (SEP-53):</p>
        <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
          {challengeMessage(request)}
        </pre>
      </div>
    </details>
  );
}

/** A radio button with a title and a description, as a card that is all clickable. */
function RadioCard({
  name,
  checked,
  onChange,
  title,
  children,
}: {
  name: string;
  checked: boolean;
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
