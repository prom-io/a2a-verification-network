import { SAFE_MAINNET_ENV } from '../testing/mainnet-env';
import { findUnsafeMainnetSettings, knownDevKeys, validateConfig } from './config-validation';

const ANVIL_KEY_0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const withEnv = (changes: Record<string, string | undefined>) => {
  const env: Record<string, string | undefined> = { ...SAFE_MAINNET_ENV, ...changes };
  for (const [key, value] of Object.entries(changes)) if (value === undefined) delete env[key];
  return env;
};
const variablesOf = (env: Record<string, unknown>) =>
  findUnsafeMainnetSettings(env).map((violation) => violation.variable);

describe('validateConfig', () => {
  it('starts with a safe mainnet environment', () => {
    expect(findUnsafeMainnetSettings(SAFE_MAINNET_ENV)).toEqual([]);
    expect(validateConfig({ ...SAFE_MAINNET_ENV })).toEqual(SAFE_MAINNET_ENV);
  });

  it('leaves local and testnet alone, defaults included', () => {
    expect(() => validateConfig({})).not.toThrow();
    expect(() => validateConfig({ NETWORK_PROFILE: 'testnet', JWT_SECRET: 'dev-secret-change-me' })).not.toThrow();
  });

  it('refuses an unknown profile instead of guessing', () => {
    expect(() => validateConfig({ NETWORK_PROFILE: 'production' })).toThrow('is not one of');
  });

  it('lists every problem at once', () => {
    let message = '';
    try {
      validateConfig({ NETWORK_PROFILE: 'mainnet' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/^Refusing to start with NETWORK_PROFILE=mainnet: \d+ unsafe setting\(s\)/);
    for (const variable of ['NODE_ENV', 'CHAIN_ID', 'BLOCKCHAIN_PRIVATE_KEY', 'JWT_SECRET', 'VERDICT_REGISTRY_ADDRESS']) {
      expect(message).toContain(`  - ${variable}: `);
    }
  });
});

describe('findUnsafeMainnetSettings', () => {
  it('knows the published development keys', () => {
    expect(knownDevKeys().has(ANVIL_KEY_0)).toBe(true);
    expect(knownDevKeys().size).toBe(10);
  });

  it.each([
    ['the anvil key', { BLOCKCHAIN_PRIVATE_KEY: ANVIL_KEY_0 }, 'BLOCKCHAIN_PRIVATE_KEY'],
    ['no key at all', { BLOCKCHAIN_PRIVATE_KEY: undefined }, 'BLOCKCHAIN_PRIVATE_KEY'],
    ['a testnet chain', { CHAIN_ID: '71234', PROM_MAINNET_CHAIN_ID: '71234' }, 'CHAIN_ID'],
    ['a chain id that does not match the pinned one', { CHAIN_ID: '8801' }, 'CHAIN_ID'],
    ['no pinned chain id', { PROM_MAINNET_CHAIN_ID: undefined }, 'PROM_MAINNET_CHAIN_ID'],
    ['a local RPC', { BLOCKCHAIN_RPC_URL: 'https://localhost:8545' }, 'BLOCKCHAIN_RPC_URL'],
    ['a plain http RPC', { BLOCKCHAIN_RPC_URL: 'http://rpc.mainnet.example' }, 'BLOCKCHAIN_RPC_URL'],
    ['a zero contract address', { VERDICT_REGISTRY_ADDRESS: '0x' + '0'.repeat(40) }, 'VERDICT_REGISTRY_ADDRESS'],
    ['two contracts at one address', { POLICY_REGISTRY_ADDRESS: '0x' + 'A1'.repeat(20) }, 'POLICY_REGISTRY_ADDRESS'],
    ['fewer confirmations than the profile', { BLOCKCHAIN_CONFIRMATIONS: '6' }, 'BLOCKCHAIN_CONFIRMATIONS'],
    ['a fee cap switched off', { MAX_FEE_PER_GAS_GWEI: '0' }, 'MAX_FEE_PER_GAS_GWEI'],
    ['the repository JWT secret', { JWT_SECRET: 'dev-secret-change-me' }, 'JWT_SECRET'],
    [
      'the development webhook secret',
      { WEBHOOK_SIGNING_SECRET: 'dev-webhook-secret-change-me' },
      'WEBHOOK_SIGNING_SECRET',
    ],
    ['one secret for JWT and CSRF', { CSRF_SECRET: 'j'.repeat(48) }, 'CSRF_SECRET'],
    ['private webhook targets', { WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' }, 'WEBHOOK_ALLOW_PRIVATE_TARGETS'],
    ['schema sync', { DATABASE_SYNCHRONIZE: 'true' }, 'DATABASE_SYNCHRONIZE'],
    ['the postgres superuser', { DATABASE_USER: 'postgres' }, 'DATABASE_USER'],
    ['slashing switched off', { SLASHING_ENABLED: 'false' }, 'SLASHING_ENABLED'],
    ['a wildcard origin', { CORS_ORIGINS: '*' }, 'CORS_ORIGINS'],
    ['test rate limits', { THROTTLE_SHORT_LIMIT: '10000' }, 'THROTTLE_SHORT_LIMIT'],
  ])('refuses %s', (_label, changes, variable) => {
    expect(variablesOf(withEnv(changes))).toEqual([variable]);
  });

  it('checks the payment rail callback only when it is configured', () => {
    const url = 'https://rail.example/verification/callbacks';

    expect(variablesOf(withEnv({ PAYMENT_RAIL_CALLBACK_URL: url }))).toEqual(['PAYMENT_RAIL_CALLBACK_SECRET']);
    expect(
      variablesOf(withEnv({ PAYMENT_RAIL_CALLBACK_URL: url, PAYMENT_RAIL_CALLBACK_SECRET: 'r'.repeat(40) })),
    ).toEqual([]);
    expect(
      variablesOf(
        withEnv({ PAYMENT_RAIL_CALLBACK_URL: 'http://rail:3003/cb', PAYMENT_RAIL_CALLBACK_SECRET: 'r'.repeat(40) }),
      ),
    ).toEqual(['PAYMENT_RAIL_CALLBACK_URL']);
  });

  it('accepts overrides that make mainnet more careful', () => {
    expect(
      variablesOf(
        withEnv({ BLOCKCHAIN_CONFIRMATIONS: '20', MAX_FEE_PER_GAS_GWEI: '30', TX_CONFIRMATION_TIMEOUT_MS: '1800000' }),
      ),
    ).toEqual([]);
  });
});
