/**
 * Parses a timeout.
 */
export function parseTimeout(value: string): number {
  const milliseconds = Number(value);
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new RangeError("Timeout must be a positive integer");
  }
  return milliseconds;
}
