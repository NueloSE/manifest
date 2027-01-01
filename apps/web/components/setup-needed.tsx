import { SECTION_TITLE } from "./card";

/** Shown in place of a demo when this server's settings are missing. */
export function SetupNeeded({ missing }: { missing: string[] }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5 sm:p-6">
      <h2 className={SECTION_TITLE}>This demo isn&apos;t set up yet</h2>
      <p className="text-sm text-pretty text-muted-foreground">
        It needs the Manifest registry on testnet and the demo accounts. In a clone of the repository, run{" "}
        <code className="font-mono text-foreground">npm run setup</code>, then restart{" "}
        <code className="font-mono text-foreground">npm run dev</code>.
      </p>
      <p className="text-sm text-pretty break-words text-muted-foreground">
        Missing settings: <span className="font-mono">{missing.join(", ")}</span>
      </p>
    </section>
  );
}
