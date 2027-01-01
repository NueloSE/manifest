/** A labelled hash or salt, in full, for anyone who wants to check it. */
export function Hash({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground">{term}</span>
      <span className="font-mono text-xs break-all">{value}</span>
    </div>
  );
}
