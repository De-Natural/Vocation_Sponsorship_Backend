/** ₦1,234.50 from kobo. */
export const formatNaira = (kobo: number) =>
  `₦${(kobo / 100).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * The same day next month (31 Jan → 28/29 Feb). With `after`, keeps adding
 * months until the date is later than it.
 */
export function addMonth(from: Date, after?: Date): Date {
  for (let n = 1; ; n += 1) {
    const d = new Date(from);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    const lastDay = new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
    ).getUTCDate();
    d.setUTCDate(Math.min(from.getUTCDate(), lastDay));
    if (!after || d > after) return d;
  }
}
