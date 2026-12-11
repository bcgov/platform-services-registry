/**
 * Like `Promise.all`, but waits for every promise to settle before rethrowing the
 * first failure. Callers that release locks or roll back afterwards must not let a
 * still-pending write land after they have moved on.
 */
export async function settleAll<T>(promises: Iterable<Promise<T>>): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((result) => (result as PromiseFulfilledResult<T>).value);
}

/**
 * Run `fn` over `items` in sequential batches of `size`, each batch in parallel.
 * Every write in a batch settles before an error propagates, and later batches
 * are not started after a failure.
 */
export async function settleInBatches<T>(items: T[], size: number, fn: (item: T) => Promise<unknown>) {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  await batches.reduce<Promise<void>>(
    (previous, batch) =>
      previous.then(async () => {
        await settleAll(batch.map(fn));
      }),
    Promise.resolve(),
  );
}
