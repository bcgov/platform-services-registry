describe('NATS credentials configuration', () => {
  const originalEnv = process.env;

  const validCredentials = {
    PRIVATE_NATS_USERNAME: 'private-user',
    PRIVATE_NATS_PASSWORD: 'private-password', // pragma: allowlist secret
    PUBLIC_NATS_USERNAME: 'public-user',
    PUBLIC_NATS_PASSWORD: 'public-password', // pragma: allowlist secret
  };

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, ...validCredentials };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('requires credentials for both Private and Public Cloud', () => {
    delete process.env.PRIVATE_NATS_USERNAME;
    delete process.env.PRIVATE_NATS_PASSWORD;
    delete process.env.PUBLIC_NATS_USERNAME;
    delete process.env.PUBLIC_NATS_PASSWORD;

    expect(() => require('./config')).toThrow('Private Cloud NATS username and password are required');
  });

  it('allows valid credentials for both Private and Public Cloud', () => {
    expect(() => require('./config')).not.toThrow();
  });

  it.each([
    ['PRIVATE_NATS_USERNAME', 'Private Cloud'],
    ['PRIVATE_NATS_PASSWORD', 'Private Cloud'],
    ['PUBLIC_NATS_USERNAME', 'Public Cloud'],
    ['PUBLIC_NATS_PASSWORD', 'Public Cloud'],
  ])('throws when %s is missing', (envName, cloud) => {
    delete process.env[envName];

    expect(() => require('./config')).toThrow(`${cloud} NATS username and password are required`);
  });

  it.each([
    ['PRIVATE_NATS_USERNAME', 'Private Cloud'],
    ['PRIVATE_NATS_PASSWORD', 'Private Cloud'],
    ['PUBLIC_NATS_USERNAME', 'Public Cloud'],
    ['PUBLIC_NATS_PASSWORD', 'Public Cloud'],
  ])('throws when %s is empty', (envName, cloud) => {
    process.env[envName] = '   ';

    expect(() => require('./config')).toThrow(`${cloud} NATS username and password are required`);
  });
});
