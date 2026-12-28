import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-6 px-6 py-24">
      <p className="text-sm font-medium uppercase tracking-widest text-zinc-500">Travel Rule kit for Stellar</p>
      <h1 className="text-5xl font-semibold tracking-tight">Manifest</h1>
      <p className="text-lg text-zinc-700 dark:text-zinc-300">
        Prove wallet ownership in one signature, and pass Travel Rule data between exchanges with only a salted hash
        on Stellar.
      </p>
      <p className="text-sm text-zinc-500">
        Work in progress for Stellar Hacks: Full Orbit. The guided demo will run here.
      </p>
      <div>
        <Link
          href="/spike"
          className="inline-block rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
        >
          Wallet signing test
        </Link>
      </div>
    </main>
  );
}
