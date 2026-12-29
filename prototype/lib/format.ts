// A fixed time zone keeps server-rendered and browser-rendered dates identical (no hydration mismatch).
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

export function formatDate(value: string | Date | null | undefined) {
  if (!value) return '';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return dateFormatter.format(date);
}
