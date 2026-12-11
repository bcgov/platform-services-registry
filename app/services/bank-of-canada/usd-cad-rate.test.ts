import {
  clearUsdCadExchangeRateCache,
  fetchUsdCadExchangeRate,
  fetchUsdCadExchangeRateForMonth,
  parseBocUsdCadMonthEndResponse,
  parseBocUsdCadResponse,
} from './usd-cad-rate';

describe('parseBocUsdCadResponse', () => {
  it('parses the Valet FXUSDCAD payload', () => {
    const result = parseBocUsdCadResponse({
      observations: [{ d: '2026-07-15', FXUSDCAD: { v: '1.4049' } }],
    });

    expect(result).toEqual({
      rate: 1.4049,
      date: '2026-07-15',
      source: 'Bank of Canada',
    });
  });

  it('rejects an empty observations list', () => {
    expect(() => parseBocUsdCadResponse({ observations: [] })).toThrow(/no FXUSDCAD observations/);
  });

  it('rejects a non-positive rate', () => {
    expect(() =>
      parseBocUsdCadResponse({
        observations: [{ d: '2026-07-15', FXUSDCAD: { v: '0' } }],
      }),
    ).toThrow(/Invalid FXUSDCAD rate/);
  });
});

describe('parseBocUsdCadMonthEndResponse', () => {
  it('uses the last observation in the month', () => {
    const result = parseBocUsdCadMonthEndResponse({
      observations: [
        { d: '2026-07-02', FXUSDCAD: { v: '1.4181' } },
        { d: '2026-07-31', FXUSDCAD: { v: '1.4029' } },
      ],
    });

    expect(result).toEqual({
      rate: 1.4029,
      date: '2026-07-31',
      source: 'Bank of Canada',
    });
  });
});

describe('fetchUsdCadExchangeRate', () => {
  beforeEach(() => {
    clearUsdCadExchangeRateCache();
  });

  it('fetches and caches the latest observation', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        observations: [{ d: '2026-07-15', FXUSDCAD: { v: '1.4049' } }],
      }),
    });

    const first = await fetchUsdCadExchangeRate(fetchImpl as unknown as typeof fetch);
    const second = await fetchUsdCadExchangeRate(fetchImpl as unknown as typeof fetch);

    expect(first.rate).toBe(1.4049);
    expect(second.rate).toBe(1.4049);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a throttled Valet response', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '0' }),
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers(),
        json: async () => ({
          observations: [{ d: '2026-07-15', FXUSDCAD: { v: '1.4049' } }],
        }),
      });

    const result = await fetchUsdCadExchangeRate(fetchImpl as unknown as typeof fetch);
    expect(result.rate).toBe(1.4049);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('fetchUsdCadExchangeRateForMonth', () => {
  beforeEach(() => {
    clearUsdCadExchangeRateCache();
  });

  it('requests the calendar month range and returns month-end', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        observations: [
          { d: '2026-07-02', FXUSDCAD: { v: '1.4181' } },
          { d: '2026-07-31', FXUSDCAD: { v: '1.4029' } },
        ],
      }),
    });

    const result = await fetchUsdCadExchangeRateForMonth(2026, 7, fetchImpl as unknown as typeof fetch);

    expect(result.rate).toBe(1.4029);
    expect(result.date).toBe('2026-07-31');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2026-07-01&end_date=2026-07-31',
      expect.any(Object),
    );
  });

  it('clamps the open month query to today and rejects an empty month', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ observations: [] }),
    });

    await expect(
      fetchUsdCadExchangeRateForMonth(2026, 9, fetchImpl as unknown as typeof fetch, new Date('2026-09-01T15:00:00Z')),
    ).rejects.toThrow(/no FXUSDCAD observations/);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2026-09-01&end_date=2026-09-01',
      expect.any(Object),
    );
  });

  it('does not reuse a value cached before the month closed once it has closed', async () => {
    const response = (date: string, rate: string) => ({
      ok: true,
      json: async () => ({ observations: [{ d: date, FXUSDCAD: { v: rate } }] }),
    });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(response('2026-11-27', '1.3900'))
      .mockResolvedValueOnce(response('2026-11-30', '1.4000'));
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      const openNow = new Date('2026-11-30T21:00:00Z');
      nowSpy.mockReturnValue(openNow.getTime());
      const open = await fetchUsdCadExchangeRateForMonth(2026, 11, fetchImpl as unknown as typeof fetch, openNow);
      expect(open.date).toBe('2026-11-27');

      // Within the 6h cache TTL, but the month has now closed.
      const closedNow = new Date('2026-12-01T00:05:00Z');
      nowSpy.mockReturnValue(closedNow.getTime());
      const closed = await fetchUsdCadExchangeRateForMonth(2026, 11, fetchImpl as unknown as typeof fetch, closedNow);
      expect(closed.date).toBe('2026-11-30');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
