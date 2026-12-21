import { expect } from '@jest/globals';

function loadConfig(envOverrides: Record<string, string | undefined>) {
  const originalEnv = process.env;
  process.env = { ...originalEnv };

  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  let loadedConfig!: typeof import('./config');
  try {
    jest.isolateModules(() => {
      loadedConfig = require('./config');
    });
    return loadedConfig;
  } finally {
    process.env = originalEnv;
  }
}

describe('config APP_ENV resolution', () => {
  it.each([undefined, '', '   ', 'staging', 'production'])(
    'throws in production server runtime when APP_ENV is %p',
    (appEnv) => {
      expect(() =>
        loadConfig({
          NODE_ENV: 'production',
          NEXT_PHASE: undefined,
          APP_ENV: appEnv,
        }),
      ).toThrow(/Invalid or missing APP_ENV/);
    },
  );

  it.each(['localdev', 'dev', 'test', 'prod'])(
    'loads cleanly in production server runtime when APP_ENV is %s',
    (appEnv) => {
      const cfg = loadConfig({
        NODE_ENV: 'production',
        NEXT_PHASE: undefined,
        APP_ENV: appEnv,
      });

      expect(cfg.APP_ENV).toBe(appEnv);
      expect(cfg.IS_LOCAL).toBe(appEnv === 'localdev');
      expect(cfg.IS_DEV).toBe(appEnv === 'dev');
      expect(cfg.IS_TEST).toBe(appEnv === 'test');
      expect(cfg.IS_PROD).toBe(appEnv === 'prod');
    },
  );

  it('allows unset APP_ENV during next build without defaulting to localdev', () => {
    const cfg = loadConfig({
      NODE_ENV: 'production',
      NEXT_PHASE: 'phase-production-build',
      APP_ENV: undefined,
    });

    expect(cfg.APP_ENV).toBe('');
    expect(cfg.IS_LOCAL).toBe(false);
    expect(cfg.IS_DEV).toBe(false);
    expect(cfg.IS_TEST).toBe(false);
    expect(cfg.IS_PROD).toBe(false);
    expect(cfg.ENABLE_DELETION_CHECK).toBe(true);
  });

  it('does not default unset APP_ENV to localdev in non-production runtimes', () => {
    const cfg = loadConfig({
      NODE_ENV: 'test',
      NEXT_PHASE: undefined,
      APP_ENV: undefined,
    });

    expect(cfg.APP_ENV).toBe('');
    expect(cfg.IS_LOCAL).toBe(false);
    expect(cfg.ENABLE_DELETION_CHECK).toBe(true);
  });
});
