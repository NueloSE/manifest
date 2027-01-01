import { ArrowRight, Check, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { Address } from "@/components/address";
import { buttonClass } from "@/components/button";
import { CARD } from "@/components/card";
import { ExternalTextLink, TextLink } from "@/components/text-link";
import { REPO_URL } from "@/lib/project";
import { publicConfig } from "@/lib/server/public-config";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-20 px-4 py-12 sm:px-6 sm:py-20">
      <header className="grid items-center gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16">
        <div className="flex flex-col gap-6">
          <p className="label-caps text-accent">Travel Rule kit for Stellar</p>
          <div className="flex flex-col gap-3">
            <h1 className="font-display text-7xl leading-[0.9] sm:text-8xl">Manifest</h1>
            <p className="font-display text-3xl leading-tight text-balance italic sm:text-4xl">
              The papers that travel with a payment.
            </p>
          </div>
          <p className="max-w-xl text-lg text-pretty text-muted-foreground">
            Prove wallet ownership in one signature, and pass Travel Rule data between exchanges with only a salted hash
            on Stellar.
          </p>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-3">
              <Link href="/demo" className={buttonClass("primary")}>
                Run the guided demo
                <ArrowRight aria-hidden className="size-4" />
              </Link>
              <Link href="/ana" className={buttonClass("secondary")}>
                Use my own wallet
              </Link>
            </div>
            <p className="max-w-xl text-sm text-pretty text-muted-foreground">
              The guided demo runs both stories on Stellar testnet in about a minute, and needs no wallet. Demo money and
              made-up people only.
            </p>
          </div>
        </div>
        <SampleManifest />
      </header>

      <Section number="01" kicker="Why" title="The problem" id="problem-heading">
        <ol className="flex flex-col border-t border-dashed border-border">
          <Point number="01" lead="Even this hackathon checks by hand.">
            Prizes go &ldquo;only to a Stellar account the verified payee controls&rdquo;, and the organizer may send a
            small test payment first.
          </Point>
          <Point number="02" lead="The law asks exchanges to check.">
            In the EU, a withdrawal above €1,000 to a self-hosted wallet needs proof that the customer controls it.
            Brazil&apos;s rules, in force since 2 February 2026, ask exchanges to identify who owns a self-hosted wallet,
            and phase in the Travel Rule between exchanges.
          </Point>
          <Point number="03" lead="Stellar has no standard for it.">
            No SEP covers the Travel Rule. Circle&apos;s Travel Rule service lists Stellar, but for its EU and Singapore
            entities it denies self-hosted recipients today.
          </Point>
        </ol>
      </Section>

      <Section
        number="02"
        kicker="How"
        title="How it works"
        id="how-heading"
        intro="Personal data travels sealed, from one exchange to the other. Stellar holds only what anyone may check: which wallets proved who controls them, each record's salted hash, and the receiving exchange's answer."
      >
        <ol className="flex flex-col border-t border-dashed border-border">
          <Story
            number={1}
            title="Withdraw to your own wallet"
            actions={
              <Link href="/ana" className={buttonClass("secondary")}>
                Withdraw as Ana
              </Link>
            }
          >
            Ana sends euros from Exchange A to a wallet she holds, and proves it&apos;s hers with one signature, as EU
            rules ask above €1,000.
          </Story>
          <Story
            number={2}
            title="Send between exchanges"
            actions={
              <>
                <Link href="/exchange-a" className={buttonClass("secondary")}>
                  Exchange A
                </Link>
                <Link href="/exchange-b" className={buttonClass("secondary")}>
                  Exchange B
                </Link>
              </>
            }
          >
            Exchange A sends Ana&apos;s euros to Lucas at Exchange B. The record goes sealed to Exchange B; Stellar gets
            a salted hash and Exchange B&apos;s answer.
          </Story>
          <Story
            number={3}
            title="Prove a wallet before a payout"
            actions={
              <Link href="/payouts" className={buttonClass("secondary")}>
                Make a payout request
              </Link>
            }
          >
            The same proof works for anyone who pays out, such as a prize fund or a payroll. The payer sends a link, the
            payee proves the wallet with one signature, and the payer checks it on Stellar before paying, with no test
            payment first.
          </Story>
        </ol>
      </Section>

      <Section number="03" kicker="Check it" title="On Stellar testnet" id="testnet-heading">
        <Suspense fallback={<div aria-hidden className="h-44 rounded-lg border border-border bg-card" />}>
          <Registry />
        </Suspense>
      </Section>
    </main>
  );
}

/**
 * An example of what Manifest moves: a Travel Rule record whose personal data
 * travels sealed to the receiving exchange, and the stub of it that goes on
 * Stellar. Drawn as a shipping manifest with a tear-off slip.
 */
function SampleManifest() {
  return (
    <figure className="flex flex-col gap-3">
      <div className="relative -rotate-1 rounded-lg border border-border bg-card font-mono text-sm shadow-[0_1px_0_var(--border),0_12px_32px_-12px_color-mix(in_oklch,var(--foreground)_18%,transparent)] motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out-quart motion-safe:hover:rotate-0">
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="flex flex-col gap-1">
            <p className="label-caps text-accent">Travel Rule record</p>
            <p className="text-xs text-muted-foreground">Exchange A → Exchange B</p>
          </div>
          <p className="label-caps text-right text-muted-foreground">
            Example
            <br />
            No. 0417
          </p>
        </div>

        <div className="relative flex flex-col gap-3 px-5 py-4">
          <ManifestLine term="Originator">
            Ana Ejemplo Costa
            <span className="block text-xs text-muted-foreground">Exchange A · Madrid, ES</span>
          </ManifestLine>
          <ManifestLine term="Beneficiary">
            Lucas Ejemplo Costa
            <span className="block text-xs text-muted-foreground">Exchange B · São Paulo, BR</span>
          </ManifestLine>
          <ManifestLine term="Amount">2,000.00 TREUR</ManifestLine>
          <p className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
            <LockKeyhole aria-hidden className="size-3.5 shrink-0 text-accent" />
            Sealed with Exchange B&apos;s key. Never on-chain.
          </p>
          <span
            aria-hidden
            className="label-caps pointer-events-none -mt-1 mr-1 self-end rotate-[-8deg] rounded-sm border-2 border-accent px-2 py-1 text-sm tracking-[0.18em] text-accent opacity-85 outline outline-1 outline-offset-2 outline-accent/60 sm:absolute sm:top-5 sm:right-4 sm:mt-0 sm:mr-0 sm:rotate-[-12deg]"
          >
            Sealed
          </span>
        </div>

        {/* The perforation: a dashed rule with a notch cut from each edge. */}
        <div aria-hidden className="relative h-0 border-t-2 border-dashed border-border">
          <span className="absolute -top-2.5 -left-2.5 size-5 rounded-full border border-border bg-background [clip-path:inset(0_0_0_50%)]" />
          <span className="absolute -top-2.5 -right-2.5 size-5 rounded-full border border-border bg-background [clip-path:inset(0_50%_0_0)]" />
        </div>

        <div className="flex flex-col gap-3 bg-muted/50 px-5 py-4">
          <p className="label-caps text-muted-foreground">On Stellar, for anyone to check</p>
          <ManifestLine term="Hash">
            <span className="break-all">sha256(salt ‖ record)</span>
            <span className="block text-xs break-all text-muted-foreground">9f3c1a7e…52d0e21a</span>
          </ManifestLine>
          <ManifestLine term="Answer">
            <span className="inline-flex items-center gap-1.5 text-success">
              <Check aria-hidden strokeWidth={2.75} className="size-3.5" />
              Accepted by Exchange B
            </span>
          </ManifestLine>
        </div>
      </div>
      <figcaption className="text-xs text-pretty text-muted-foreground">
        An example record. The details travel sealed to Exchange B; Stellar holds only the salted hash and Exchange
        B&apos;s answer.
      </figcaption>
    </figure>
  );
}

function ManifestLine({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
      <span className="label-caps pt-0.5 text-muted-foreground">{term}</span>
      <span className="text-foreground">{children}</span>
    </div>
  );
}

/** A part of the page, with its number and title in the margin column, as on the demo pages. */
function Section({
  number,
  kicker,
  title,
  id,
  intro,
  children,
}: {
  number: string;
  kicker: string;
  title: string;
  id: string;
  intro?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="grid gap-8 border-t border-border pt-10 lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-16"
    >
      <div className="flex flex-col gap-3">
        <p className="label-caps text-accent">
          {number} — {kicker}
        </p>
        <h2 id={id} className="font-display text-4xl leading-tight sm:text-5xl">
          {title}
        </h2>
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        {intro && <p className="max-w-2xl text-lg text-pretty text-muted-foreground">{intro}</p>}
        {children}
      </div>
    </section>
  );
}

/** The registry this server uses, read from its settings at request time. */
async function Registry() {
  await connection();
  const config = publicConfig();
  return (
    <div className={CARD}>
      {config.ready ? (
        <>
          <div className="flex flex-col gap-2">
            <p className="label-caps text-muted-foreground">The registry contract</p>
            <Address value={config.registryId} kind="contract" label="registry contract" />
          </div>
          <p className="max-w-2xl text-sm text-pretty text-muted-foreground">
            It holds the exchanges and their accounts, ownership proofs, and each transfer&apos;s hash and answer. The
            registry page reads it live, and checks that it runs the build CI made from this repository.
          </p>
          <TextLink href="/registry">See what the registry holds</TextLink>
        </>
      ) : (
        <>
          <p className="text-sm text-pretty text-muted-foreground">
            This server isn&apos;t set up with a registry yet. The README shows how to run Manifest on your own computer.
          </p>
          <ExternalTextLink href={`${REPO_URL}#run-it-locally`}>Run it locally</ExternalTextLink>
        </>
      )}
    </div>
  );
}

function Point({ number, lead, children }: { number: string; lead: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3 border-b border-dashed border-border py-5 sm:grid-cols-[3.5rem_minmax(0,1fr)]">
      <span aria-hidden className="pt-1 font-mono text-sm text-accent">
        {number}
      </span>
      <p className="text-pretty text-muted-foreground">
        <span className="font-medium text-foreground">{lead}</span> {children}
      </p>
    </li>
  );
}

function Story({
  number,
  title,
  actions,
  children,
}: {
  number: number;
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3 border-b border-dashed border-border py-7 sm:grid-cols-[3.5rem_minmax(0,1fr)]">
      <span aria-hidden className="font-display text-5xl leading-none text-accent">
        {number}
      </span>
      <div className="flex flex-col gap-3">
        <h3 className="font-display text-3xl leading-tight">
          <span className="sr-only">{number}. </span>
          {title}
        </h3>
        <p className="max-w-2xl text-pretty text-muted-foreground">{children}</p>
        <div className="flex flex-wrap gap-3 pt-1">{actions}</div>
      </div>
    </li>
  );
}
