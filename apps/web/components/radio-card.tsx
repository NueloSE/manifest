import type { ReactNode } from "react";

/** A radio button with a title and a description, as a card that is all clickable. */
export function RadioCard({
  name,
  checked,
  disabled = false,
  onChange,
  title,
  children,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-md border border-input bg-card p-4 transition-colors duration-150 ease-out-quart motion-reduce:transition-none hover:bg-muted/60 has-checked:border-accent has-checked:bg-accent/5 has-checked:ring-1 has-checked:ring-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background has-disabled:cursor-not-allowed has-disabled:opacity-60 has-disabled:hover:bg-card">
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="mt-0.5 size-4 shrink-0 accent-accent focus-visible:outline-hidden"
      />
      <span className="flex flex-col gap-1">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-sm text-pretty text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}
