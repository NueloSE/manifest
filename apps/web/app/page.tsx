import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { buttonClass } from "@/components/button";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-6 px-4 py-24 sm:px-6">
      <p className="text-sm font-medium tracking-widest text-muted-foreground uppercase">Travel Rule kit for Stellar</p>
      <h1 className="text-5xl font-semibold tracking-tight">Manifest</h1>
      <p className="text-lg text-pretty text-muted-foreground">
        Prove wallet ownership in one signature, and pass Travel Rule data between exchanges with only a salted hash
        on Stellar.
      </p>
      <p className="text-sm text-pretty text-muted-foreground">
        Work in progress for Stellar Hacks: Full Orbit. It runs on Stellar testnet with demo money.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/ana" className={buttonClass("primary")}>
          Withdraw to your own wallet
          <ArrowRight aria-hidden className="size-4" />
        </Link>
        <Link href="/spike" className={buttonClass("secondary")}>
          Wallet signing test
        </Link>
      </div>
    </main>
  );
}
