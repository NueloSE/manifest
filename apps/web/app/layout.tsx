import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, Instrument_Serif } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import { focusRing } from "@/components/button";
import { Mark } from "@/components/mark";
import { NavLinks, SiteNav } from "@/components/site-nav";
import { ExternalTextLink, TextLink } from "@/components/text-link";
import { REPO_URL } from "@/lib/project";
import "./globals.css";

// An engineered sans for reading, a typewriter mono for addresses, hashes and
// field labels, and a serif for headlines: the faces of a printed manifest.
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-instrument-serif",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  title: "Manifest · Travel Rule kit for Stellar",
  description:
    "Prove wallet ownership in one signature and pass Travel Rule data between exchanges, with only a salted hash on Stellar.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${plexSans.variable} ${plexMono.variable} ${instrumentSerif.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <a
          href="#content"
          className={`sr-only rounded-sm bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 ${focusRing}`}
        >
          Skip to content
        </a>
        <header className="border-b border-border">
          <div className="mx-auto flex w-full max-w-6xl flex-col px-4 pt-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-6 sm:py-3">
            <div className="flex items-center justify-between gap-3">
              <Link
                href="/"
                className={`-mx-1 inline-flex min-h-10 items-center gap-2 rounded-sm px-1 text-foreground ${focusRing}`}
              >
                <Mark className="size-6 text-accent" />
                <span className="font-display text-2xl leading-none">Manifest</span>
              </Link>
              <span className="label-caps rounded-sm border border-dashed border-input px-1.5 py-0.5 text-muted-foreground">
                Testnet
              </span>
            </div>
            {/* The current page is known only at request time; until then, no link is marked. */}
            <Suspense fallback={<NavLinks pathname={null} />}>
              <SiteNav />
            </Suspense>
          </div>
        </header>
        <div id="content" className="flex flex-1 flex-col">
          {children}
        </div>
        <footer className="border-t border-border">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <p className="flex items-center gap-2 text-sm text-pretty text-muted-foreground">
              <Mark className="size-4 shrink-0" />
              Manifest runs on Stellar testnet: demo money and made-up people only.
            </p>
            <ul className="flex flex-wrap gap-x-5">
              <li>
                <ExternalTextLink href={REPO_URL}>The code, on GitHub</ExternalTextLink>
              </li>
              <li>
                <ExternalTextLink href={`${REPO_URL}/blob/main/docs/sep_travelrule.md`}>The draft SEP</ExternalTextLink>
              </li>
              <li>
                <TextLink href="/spike">Wallet signing test</TextLink>
              </li>
            </ul>
          </div>
        </footer>
      </body>
    </html>
  );
}
