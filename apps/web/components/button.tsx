import { Loader2 } from "lucide-react";
import type { ComponentProps } from "react";

/** The focus ring every interactive element uses: visible on keyboard focus, kept in forced-colors mode. */
export const focusRing =
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

// Primary is for the one main action of a step; secondary and ghost are for the rest.
const VARIANTS = {
  primary:
    "bg-primary text-primary-foreground shadow-[inset_0_-2px_0_0_rgb(0_0_0/0.18)] hover:bg-primary/88 disabled:hover:bg-primary",
  secondary: "border border-input bg-card text-foreground hover:border-foreground/60 hover:bg-muted disabled:hover:border-input disabled:hover:bg-card",
  ghost: "text-foreground underline decoration-transparent underline-offset-4 hover:bg-muted hover:decoration-input disabled:hover:bg-transparent",
} as const;

export type ButtonVariant = keyof typeof VARIANTS;

/** A button's classes, for a link that should look like one. */
export function buttonClass(variant: ButtonVariant = "primary", className = ""): string {
  return `inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-[background-color,border-color,text-decoration-color,transform] duration-150 ease-out-quart enabled:active:translate-y-px motion-reduce:transition-none motion-reduce:enabled:active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing} ${VARIANTS[variant]} ${className}`;
}

export function Button({
  variant = "primary",
  loading = false,
  disabled,
  className = "",
  children,
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; loading?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClass(variant, className)}
    >
      {loading && <Loader2 aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />}
      {children}
    </button>
  );
}
