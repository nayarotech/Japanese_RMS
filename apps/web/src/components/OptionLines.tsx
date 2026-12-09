/**
 * The options chosen on an order line, one per line with a leading "+":
 *   +大盛り
 *   +コーラ
 * A one-line " / " join was ambiguous on kitchen tickets when an option name itself contains "/".
 */
export function OptionLines({ names, className = "" }: { names: string[]; className?: string }) {
  if (names.length === 0) return null;
  return (
    <span className={`block ${className}`}>
      {names.map((n, i) => (
        <span key={i} className="block">
          +{n}
        </span>
      ))}
    </span>
  );
}
