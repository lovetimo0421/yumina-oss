/**
 * `fn` over `items`, at most `limit` at a time, results in order. For admin lists that read a few rows per
 * item: one after another was seconds (clubs, 12/08), all at once could take the whole connection pool.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const at = next++; out[at] = await fn(items[at]!); }
  }));
  return out;
}
