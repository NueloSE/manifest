import { Building2, Check, Wallet, X } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { Address } from "@/components/address";
import { Alert } from "@/components/alert";
import { CARD } from "@/components/card";
import { Fact, Facts } from "@/components/facts";
import { SetupNeeded } from "@/components/setup-needed";
import { PageShell } from "@/components/page-header";
import { Badge } from "@/components/status-badge";
import { ExternalTextLink } from "@/components/text-link";
import { VERIFY_BUILD_URL } from "@/lib/project";
import { publicConfig } from "@/lib/server/public-config";
import { loadRegistry, lookUpAddress, type AddressLookup, type RegistryExchange } from "@/lib/server/registry";
import { services } from "@/lib/server/services";
import { exchangeName } from "@/lib/transfer";
import { LookupForm, type Example } from "./lookup-form";

export const metadata: Metadata = {
  title: "Registry · Manifest",
  description:
    "The Manifest registry on Stellar testnet, read from the contract: the code it runs, the exchanges in it, and which exchange holds an address.",
};

export default function RegistryPage({ searchParams }: PageProps<"/registry">) {
  return (
    <PageShell
      kicker="On Stellar · The Soroban contract"
      title="The registry"
      note="Read from Stellar testnet each time the page loads."
      intro={
        <>
          <p>
            One contract that exchanges read before they send: which exchange holds an address, where each exchange
            publishes its Travel Rule details, and each transfer&apos;s salted hash and answer. It holds no personal data.
          </p>
        </>
      }
    >
      <Suspense fallback={<RegistrySkeleton />}>
        <Registry />
      </Suspense>

      <section aria-labelledby="lookup-heading" className={CARD}>
        <div className="flex flex-col gap-2">
          <h2 id="lookup-heading" className="font-display text-2xl leading-tight text-balance">
            Who holds an address?
          </h2>
          <p className="text-sm text-pretty text-muted-foreground">
            An exchange asks this before it sends. <code className="font-mono text-foreground">vasp_of</code> names
            the exchange that linked the address, or none, and then the sender treats it as a self-hosted wallet.
          </p>
        </div>
        <Suspense fallback={<LookupForm />}>
          <LookupFormFor searchParams={searchParams} />
        </Suspense>
        {/* Announces each new answer; the answers themselves carry no live roles, so nothing is read twice. */}
        <div aria-live="polite">
          <Suspense fallback={<LookupPending />}>
            <LookupResult searchParams={searchParams} />
          </Suspense>
        </div>
      </section>
    </PageShell>
  );
}

type SearchParams = PageProps<"/registry">["searchParams"];

/** The `address` search parameter, trimmed; "" when there's none. */
async function addressParam(searchParams: SearchParams): Promise<string> {
  const value = (await searchParams).address;
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** The part read from Stellar on each request: the contract and the demo's exchanges. */
async function Registry() {
  // Settings come from the environment at request time, not at build time.
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;

  let view;
  try {
    view = await loadRegistry(services());
  } catch (error) {
    return (
      <Alert title="Couldn't read the registry">
        Stellar didn&apos;t answer: {firstLine(error)} Reload the page to try again.
      </Alert>
    );
  }

  const matches = view.wasmHash === view.attestedHash;
  return (
    <>
      <section aria-labelledby="contract-heading" className={CARD}>
        <h2 id="contract-heading" className="font-display text-2xl leading-tight text-balance">
          The contract
        </h2>
        <Facts>
          <Fact term="Contract">
            <Address value={view.contractId} kind="contract" label="registry contract" />
          </Fact>
          <Fact term="Admin">
            <span className="flex flex-col gap-1">
              <Address value={view.admin} label="registry admin" />
              <span className="text-pretty text-muted-foreground">
                Registers exchanges and can suspend them. Only an exchange&apos;s own admin can link its accounts,
                commit or decide, so the registry admin can&apos;t act for one.
              </span>
            </span>
          </Fact>
          <Fact term="Code it runs">
            <span className="flex flex-col items-start gap-2">
              <span className="font-mono break-all">{view.wasmHash ?? "Not a wasm contract"}</span>
              {view.wasmHash === null ? (
                <Badge tone="failed">Not CI&apos;s build</Badge>
              ) : matches ? (
                <Badge tone="done">Matches CI&apos;s attested build</Badge>
              ) : (
                <Badge tone="failed">Not CI&apos;s attested build</Badge>
              )}
              {!matches && (
                <span className="text-muted-foreground">
                  CI&apos;s attested build: <span className="font-mono break-all">{view.attestedHash}</span>
                </span>
              )}
            </span>
          </Fact>
        </Facts>
        <div className="flex flex-col gap-1">
          <p className="text-sm text-pretty text-muted-foreground">
            Stellar names a contract&apos;s code by its SHA-256. CI built this code from the repository, and GitHub
            signed a record of that build, so you can check it without trusting this site.
          </p>
          <ExternalTextLink href={VERIFY_BUILD_URL}>How to check the build yourself</ExternalTextLink>
        </div>
      </section>

      <section aria-labelledby="exchanges-heading" className={CARD}>
        <div className="flex flex-col gap-2">
          <h2 id="exchanges-heading" className="font-display text-2xl leading-tight text-balance">
            Exchanges
          </h2>
          <p className="text-sm text-pretty text-muted-foreground">
            The contract has no call that lists exchanges, so this page asks it about the two this demo runs, by their
            IDs and accounts, as another exchange would.
          </p>
        </div>
        <ul className="flex flex-col gap-4">
          {view.exchanges.map((exchange) => (
            <ExchangeEntry key={exchange.id} exchange={exchange} />
          ))}
        </ul>
      </section>
    </>
  );
}

function ExchangeEntry({ exchange }: { exchange: RegistryExchange }) {
  const { vasp } = exchange;
  const linked = exchange.linkedTo === exchange.id;
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">{exchange.name}</h3>
        {!vasp ? (
          <Badge tone="failed">Not in the registry</Badge>
        ) : vasp.active ? (
          <Badge tone="done">Active</Badge>
        ) : (
          <Badge tone="failed">Suspended</Badge>
        )}
      </div>
      <Facts>
        <Fact term="Registry ID">
          <span className="font-mono">{exchange.id}</span>
        </Fact>
        {vasp && (
          <>
            <Fact term="Home domain">
              <HomeDomain homeDomain={vasp.home_domain} tomlUrl={exchange.tomlUrl} name={exchange.name} />
            </Fact>
            <Fact term="Admin">
              <Address value={vasp.admin} label={`${exchange.name}'s admin`} />
            </Fact>
          </>
        )}
        <Fact term="Linked account">
          <span className="flex flex-col gap-1">
            <Address value={exchange.account} label={`${exchange.name}'s account`} />
            <Verdict ok={linked}>
              <code className="font-mono">vasp_of</code> answers{" "}
              <span className="font-mono">{exchange.linkedTo ?? "none"}</span>
            </Verdict>
          </span>
        </Fact>
      </Facts>
    </li>
  );
}

/** A home domain and a link to the stellar.toml it serves. */
function HomeDomain({ homeDomain, tomlUrl, name }: { homeDomain: string; tomlUrl: string | null; name: string }) {
  return (
    <span className="flex flex-col items-start">
      <span className="font-mono break-all">{homeDomain}</span>
      {tomlUrl && (
        <ExternalTextLink href={tomlUrl}>
          Its stellar.toml<span className="sr-only"> of {name}</span>
        </ExternalTextLink>
      )}
    </span>
  );
}

/** A check's result in words, with an icon, so it never depends on color alone. */
function Verdict({ ok, children }: { ok: boolean; children: ReactNode }) {
  const Icon = ok ? Check : X;
  return (
    <span className={`flex items-center gap-1.5 ${ok ? "text-success" : "text-destructive"}`}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="text-foreground">{children}</span>
    </span>
  );
}

/** The form, filled in with the address in the URL, and two addresses to try. */
async function LookupFormFor({ searchParams }: { searchParams: SearchParams }) {
  const address = await addressParam(searchParams);
  // Search params alone don't make this request-time: the settings must not be read at build time.
  await connection();
  const config = publicConfig();
  const examples: Example[] = config.ready
    ? [
        { label: "Exchange B's account", address: config.exchangeB.account },
        ...(config.demoWallet ? [{ label: "Ana's demo wallet", address: config.demoWallet.address }] : []),
      ]
    : [];
  return <LookupForm defaultValue={address} examples={examples} />;
}

/** The registry's answer about the address in the URL. */
async function LookupResult({ searchParams }: { searchParams: SearchParams }) {
  const address = await addressParam(searchParams);
  // The answer is read from Stellar for each request, never ahead of one.
  await connection();
  if (!address || !publicConfig().ready) return null;

  let lookup: AddressLookup;
  try {
    lookup = await lookUpAddress(services().chain, address);
  } catch (error) {
    return (
      <Answer kind="failed" title="Couldn't ask the registry">
        <p>Stellar didn&apos;t answer: {firstLine(error)} Ask again in a moment.</p>
      </Answer>
    );
  }

  if (lookup.kind === "secret") {
    return (
      <Answer kind="failed" title="That's a secret key, not an address">
        <p>
          Anyone with a secret key controls its account, so never paste one into a website. If it holds anything real,
          move it to a new account.
        </p>
      </Answer>
    );
  }

  if (lookup.kind === "invalid") {
    return (
      <Answer kind="failed" title="That isn't a Stellar address">
        <p>
          <span className="font-mono break-all text-foreground">{lookup.input}</span> isn&apos;t an account (G…) or a
          contract (C…) address. Check for a missing or extra character.
        </p>
      </Answer>
    );
  }

  if (lookup.kind === "unlinked") {
    return (
      <Answer kind="wallet" title="No exchange holds this address">
        <Facts>
          <Fact term="Address">
            <Address value={lookup.address} kind={lookup.address.startsWith("C") ? "contract" : "account"} />
          </Fact>
          <Fact term="vasp_of">
            <span className="font-mono">none</span>
          </Fact>
        </Facts>
        <p>
          To an exchange that uses Manifest, it&apos;s a self-hosted wallet. Above €1,000, the exchange asks its owner to
          prove control before it pays, as in story 1.
        </p>
      </Answer>
    );
  }

  const name = exchangeName(lookup.id);
  return (
    <Answer kind="exchange" title={`${name} holds this address`}>
      <Facts>
        <Fact term="Address">
          <Address value={lookup.address} kind={lookup.address.startsWith("C") ? "contract" : "account"} />
        </Fact>
        <Fact term="vasp_of">
          <span className="font-mono">{lookup.id}</span>
        </Fact>
        {lookup.vasp && (
          <Fact term="Home domain">
            <HomeDomain homeDomain={lookup.vasp.home_domain} tomlUrl={lookup.tomlUrl} name={name} />
          </Fact>
        )}
      </Facts>
      <p>
        An exchange that sends here first sends {name} the Travel Rule record, sealed for the key in its stellar.toml,
        as in story 2.
        {lookup.vasp && !lookup.vasp.active && ` ${name} is suspended, so the registry won't take its transfers now.`}
      </p>
    </Answer>
  );
}

const ANSWER_ICONS = { exchange: Building2, wallet: Wallet, failed: X } as const;

/** One answer from the registry. Plain markup: the live region around it announces it. */
function Answer({
  kind,
  title,
  children,
}: {
  /** Who holds the address, or "failed" when there's no answer. */
  kind: keyof typeof ANSWER_ICONS;
  title: string;
  children: ReactNode;
}) {
  const failed = kind === "failed";
  const Icon = ANSWER_ICONS[kind];
  return (
    <div
      className={`flex flex-col gap-3 rounded-lg border p-4 text-sm text-pretty text-muted-foreground ${failed ? "border-destructive/60" : "border-border"}`}
    >
      <p className="flex items-center gap-2 font-medium text-foreground">
        <Icon aria-hidden className={`size-4 shrink-0 ${failed ? "text-destructive" : "text-muted-foreground"}`} />
        {title}
      </p>
      {children}
    </div>
  );
}

function LookupPending() {
  return (
    <div aria-hidden className="h-28 rounded-lg border border-border bg-muted/40 motion-safe:animate-pulse" />
  );
}

/** The first line of an error, for a sentence. */
function firstLine(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).split("\n")[0]?.trim() || "no answer";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Shaped like the cards it stands in for, so nothing jumps when they arrive. */
function RegistrySkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        Reading the registry from Stellar…
      </p>
      {[3, 2].map((rows, card) => (
        <div
          key={card}
          aria-hidden
          className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 sm:p-6"
        >
          <div className="h-6 w-36 rounded-md bg-muted motion-safe:animate-pulse" />
          {Array.from({ length: rows }, (_, row) => (
            <div key={row} className="h-14 rounded-md bg-muted motion-safe:animate-pulse" />
          ))}
        </div>
      ))}
    </div>
  );
}
