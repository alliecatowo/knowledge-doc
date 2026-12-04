/**
 * Parses a timeout in milliseconds from numeric text.
 *
 * @param value - Text whose numeric conversion must be a positive integer.
 * @returns The timeout in milliseconds.
 * @throws {@link RangeError} If the numeric conversion is not a positive integer.
 *
 * @example
 * parseTimeout("1500"); // 1500 milliseconds
 */
export function parseTimeout(value: string): number {
  const milliseconds = Number(value);
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new RangeError("Timeout must be a positive integer");
  }
  return milliseconds;
}
