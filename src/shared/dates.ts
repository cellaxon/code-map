/** The date of a saved time where the reader is. Older records hold only a date, which is shown as it is. */
export function localDay(saved: string): string {
  const at = /^\d{4}-\d\d-\d\dT/.test(saved) ? new Date(saved) : undefined
  if (!at || Number.isNaN(at.getTime())) return saved
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}
