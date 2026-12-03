export type SignalTone = "fine" | "muted" | "attention" | "critical";

export interface SignalGlyphProps {
  tone: SignalTone;
  size?: number;
  className?: string;
}

export function SignalGlyph({ tone, size = 10, className = "" }: SignalGlyphProps) {
  const color =
    tone === "fine"
      ? "var(--text-1)"
      : tone === "muted"
        ? "var(--text-2)"
        : tone === "attention"
          ? "var(--signal-attention)"
          : "var(--signal-critical)";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={className}
      style={{ color, flexShrink: 0, display: "inline-block" }}
    >
      {tone === "fine" && <circle cx="6" cy="6" r="4.5" fill="currentColor" />}
      {tone === "muted" && (
        <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.75" />
      )}
      {tone === "attention" && <polygon points="6,1.5 11,10.5 1,10.5" fill="currentColor" />}
      {tone === "critical" && <rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor" />}
    </svg>
  );
}
