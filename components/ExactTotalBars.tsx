// Horizontal pixel bars for exact totals (lower is better). The lowest measured bar is drawn in signal red.
// A bar whose value is null is "not measured yet": it is shown as the word "pending", never as a zero-length bar.
export type ExactTotalBar = { label: string; value: number | null; note?: string };

export function ExactTotalBars({ bars, caption }: { bars: ExactTotalBar[]; caption: string }) {
  const measured = bars.flatMap((bar) => (bar.value === null ? [] : [bar.value]));
  const longest = Math.max(...measured);
  const lowest = Math.min(...measured);
  return (
    <figure className="total-bars">
      <figcaption className="muted">{caption}</figcaption>
      <ul>
        {bars.map((bar) => (
          <li key={bar.label}>
            <span className="total-bars-label">{bar.label}</span>
            {bar.value === null ? (
              <span className="total-bars-pending">pending</span>
            ) : (
              <span className="total-bars-track">
                <span
                  className={bar.value === lowest ? 'total-bars-fill total-bars-best' : 'total-bars-fill'}
                  style={{ width: `${(100 * bar.value) / longest}%` }}
                />
                <span className="total-bars-value">{bar.value.toLocaleString('en-US')}</span>
              </span>
            )}
            {bar.note && <span className="total-bars-note muted">{bar.note}</span>}
          </li>
        ))}
      </ul>
    </figure>
  );
}
