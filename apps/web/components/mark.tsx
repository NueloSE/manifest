/**
 * Manifest's mark: a cargo tag, the label that travels with a shipment, as
 * Travel Rule data travels with a payment. Drawn in the current text color.
 */
export function Mark({ className = "size-6" }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M2.75 12 8 6.25h12.25a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H8Z" />
      <circle cx="7.75" cy="12" r="1.25" />
      <path d="M12 10.25h6M12 13.75h4" />
    </svg>
  );
}
