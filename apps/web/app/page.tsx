import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass, focusRing } from "@/components/button";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-4 py-24 sm:px-6">
      <p className="text-sm font-medium tracking-widest text-muted-foreground uppercase">Travel Rule kit for Stellar</p>
      <h1 className="text-5xl font-semibold tracking-tight">Manifest</h1>
      <p className="text-lg text-pretty text-muted-foreground">
        Prove wallet ownership in one signature, and pass Travel Rule data between exchanges with only a salted hash
        on Stellar.
      </p>
      <p className="text-sm text-pretty text-muted-foreground">
        Work in progress for Stellar Hacks: Full Orbit. It runs on Stellar testnet with demo money and made-up people.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Story
          title="Withdraw to your own wallet"
          actions={
            <Link href="/ana" className={buttonClass("primary")}>
              Withdraw as Ana
              <ArrowRight aria-hidden className="size-4" />
            </Link>
          }
        >
          Ana sends euros from Exchange A to a wallet she holds, and proves it&apos;s hers with one signature, as EU
          rules ask above €1,000.
        </Story>
        <Story
          title="Send between exchanges"
          actions={
            <>
              <Link href="/exchange-a" className={buttonClass("primary")}>
                Exchange A
                <ArrowRight aria-hidden className="size-4" />
              </Link>
              <Link href="/exchange-b" className={buttonClass("secondary")}>
                Exchange B
              </Link>
            </>
          }
        >
          Exchange A sends Ana&apos;s euros to Lucas at Exchange B. The record goes sealed to Exchange B; Stellar gets a
          salted hash and Exchange B&apos;s answer.
        </Story>
      </div>

      <Link
        href="/spike"
        className={`-mx-1 inline-flex min-h-10 w-fit items-center rounded-sm px-1 text-sm text-muted-foreground underline decoration-input underline-offset-4 hover:text-foreground hover:decoration-foreground ${focusRing}`}
      >
        Wallet signing test
      </Link>
    </main>
  );
}

function Story({ title, actions, children }: { title: string; actions: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="flex-1 text-sm text-pretty text-muted-foreground">{children}</p>
      <div className="flex flex-wrap gap-3 pt-1">{actions}</div>
    </section>
  );
}
