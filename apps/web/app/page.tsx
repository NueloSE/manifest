import { ArrowRight } from "lucide-react";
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
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-14 px-4 py-16 sm:px-6 sm:py-24">
      <header className="flex flex-col gap-6">
        <p className="text-sm font-medium tracking-widest text-muted-foreground uppercase">Travel Rule kit for Stellar</p>
        <h1 className="text-5xl font-semibold tracking-tight">Manifest</h1>
        <p className="text-lg text-pretty text-muted-foreground">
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
          <p className="text-sm text-pretty text-muted-foreground">
            The guided demo runs both stories on Stellar testnet in about a minute, and needs no wallet. Demo money and
            made-up people only.
          </p>
        </div>
      </header>

      <section aria-labelledby="problem-heading" className="flex flex-col gap-4">
        <h2 id="problem-heading" className="text-2xl font-semibold tracking-tight">
          The problem
        </h2>
        <ul className="flex flex-col gap-4 text-pretty text-muted-foreground">
          <Point lead="Even this hackathon checks by hand.">
            Prizes go &ldquo;only to a Stellar account the verified payee controls&rdquo;, and the organizer may send a
            small test payment first.
          </Point>
          <Point lead="The law asks exchanges to check.">
            In the EU, a withdrawal above €1,000 to a self-hosted wallet needs proof that the customer controls it.
            Brazil&apos;s rules, in force since 2 February 2026, ask exchanges to identify who owns a self-hosted wallet,
            and phase in the Travel Rule between exchanges.
          </Point>
          <Point lead="Stellar has no standard for it.">
            No SEP covers the Travel Rule. Circle&apos;s Travel Rule service lists Stellar, but for its EU and Singapore
            entities it denies self-hosted recipients today.
          </Point>
        </ul>
      </section>

      <section aria-labelledby="how-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h2 id="how-heading" className="text-2xl font-semibold tracking-tight">
            How it works
          </h2>
          <p className="text-pretty text-muted-foreground">
            Personal data travels sealed, from one exchange to the other. Stellar holds only what anyone may check:
            which wallets proved who controls them, each record&apos;s salted hash, and the receiving exchange&apos;s
            answer.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Story
            title="1. Withdraw to your own wallet"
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
            title="2. Send between exchanges"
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
            wide
            title="3. Prove a wallet before a payout"
            actions={
              <Link href="/payouts" className={buttonClass("secondary")}>
                Make a payout request
              </Link>
            }
          >
            The same proof works for anyone who pays out, such as a prize fund or a payroll. The payer sends a link,
            the payee proves the wallet with one signature, and the payer checks it on Stellar before paying, with no
            test payment first.
          </Story>
        </div>
      </section>

      <section aria-labelledby="testnet-heading" className="flex flex-col gap-4">
        <h2 id="testnet-heading" className="text-2xl font-semibold tracking-tight">
          On Stellar testnet
        </h2>
        <Suspense fallback={<div aria-hidden className="h-24 rounded-xl border border-border bg-card shadow-xs" />}>
          <Registry />
        </Suspense>
        <nav aria-label="Code and tools" className="flex flex-col">
          <ExternalTextLink href={REPO_URL}>The code, on GitHub</ExternalTextLink>
          <TextLink href="/spike">Wallet signing test</TextLink>
        </nav>
      </section>
    </main>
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
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">The registry contract</p>
            <Address value={config.registryId} kind="contract" label="registry contract" />
          </div>
          <p className="text-sm text-pretty text-muted-foreground">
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

function Point({ lead, children }: { lead: string; children: ReactNode }) {
  return (
    <li className="border-l-2 border-border pl-4">
      <span className="font-medium text-foreground">{lead}</span> {children}
    </li>
  );
}

function Story({
  title,
  actions,
  wide = false,
  children,
}: {
  title: string;
  actions: ReactNode;
  /** Across both columns. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6 ${wide ? "sm:col-span-2" : ""}`}
    >
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="flex-1 text-sm text-pretty text-muted-foreground">{children}</p>
      <div className="flex flex-wrap gap-3 pt-1">{actions}</div>
    </section>
  );
}
