import { settleAll, settleInBatches } from './settle-all';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('settleAll', () => {
  it('waits for slower writes to finish before rethrowing the first failure', async () => {
    const slow = deferred();
    let slowFinished = false;
    const pending = settleAll([
      Promise.reject(new Error('first write failed')),
      slow.promise.then(() => {
        slowFinished = true;
      }),
    ]);

    let settled = false;
    pending.catch(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    slow.resolve();
    await expect(pending).rejects.toThrow('first write failed');
    expect(slowFinished).toBe(true);
  });

  it('returns values in order when everything succeeds', async () => {
    await expect(settleAll([Promise.resolve(1), Promise.resolve(2)])).resolves.toEqual([1, 2]);
  });
});

describe('settleInBatches', () => {
  it('does not start later batches after a failure', async () => {
    const started: number[] = [];
    await expect(
      settleInBatches([1, 2, 3, 4], 2, async (item) => {
        started.push(item);
        if (item === 1) throw new Error('batch one failed');
      }),
    ).rejects.toThrow('batch one failed');
    expect(started).toEqual([1, 2]);
  });
});
