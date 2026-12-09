/**
 * The options chosen on an order line, on one line, each marked with a leading "+":
 *   +大盛り / +オレンジジュース
 * The "+" shows where each option starts even when an option name itself contains "/".
 */
export function OptionLines({ names, className = "" }: { names: string[]; className?: string }) {
  if (names.length === 0) return null;
  return <span className={`block ${className}`}>{names.map((n) => `+${n}`).join(" / ")}</span>;
}
