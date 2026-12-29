"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button, focusRing } from "@/components/button";
import { linkClass } from "@/components/text-link";
import { looksLikeSecretKey } from "@/lib/stellar";

const SECRET_KEY_ERROR =
  "That's a secret key, not an address, so it went nowhere. Never paste one into a website: anyone with it controls the account.";

/** An address to try, such as an exchange's account. */
export interface Example {
  label: string;
  address: string;
}

/**
 * Asks who holds an address. It navigates to /registry?address=…, so the
 * server reads the registry and the answer has its own URL. Without
 * JavaScript, the form does the same as a plain GET.
 */
export function LookupForm({ defaultValue = "", examples = [] }: { defaultValue?: string; examples?: Example[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function ask(address: string) {
    // A secret key would end up in the URL, the browser's history and the server's logs: refuse it here.
    if (looksLikeSecretKey(address)) {
      if (input.current) {
        input.current.value = "";
        input.current.focus();
      }
      setError(SECRET_KEY_ERROR);
      return;
    }
    setError(null);
    // The page stays where it is; the answer appears under the form.
    startTransition(() => router.push(`/registry?address=${encodeURIComponent(address.trim())}`, { scroll: false }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    ask(input.current?.value ?? "");
  }

  return (
    <form action="/registry" method="get" onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="address" className="text-sm font-medium">
          Stellar address
        </label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            ref={input}
            id="address"
            name="address"
            type="text"
            required
            defaultValue={defaultValue}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="G… or C…"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "address-error address-help" : "address-help"}
            className={`h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 font-mono text-sm aria-invalid:border-destructive sm:flex-1 ${focusRing}`}
          />
          <Button type="submit" loading={pending}>
            {pending ? "Asking the registry…" : "Ask the registry"}
          </Button>
        </div>
        {error && (
          <p id="address-error" role="alert" className="text-sm text-pretty text-destructive">
            {error}
          </p>
        )}
        <p id="address-help" className="text-sm text-pretty text-muted-foreground">
          An account (G…) or a contract (C…), 56 characters.
        </p>
      </div>
      {examples.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
          <span>Or try</span>
          {examples.map((example) => (
            <button
              key={example.address}
              type="button"
              disabled={pending}
              className={`${linkClass} disabled:cursor-not-allowed disabled:opacity-60`}
              onClick={() => {
                if (input.current) input.current.value = example.address;
                ask(example.address);
              }}
            >
              {example.label}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
