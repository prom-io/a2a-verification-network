import {
  NETWORK_PROFILES,
  profileNameFor,
  resolveNetworkProfile,
} from './network.config';

describe('network profiles', () => {
  it('follows CHAIN_ID when no profile is named, and never infers mainnet', () => {
    expect(profileNameFor({})).toBe('local');
    expect(profileNameFor({ CHAIN_ID: '1337' })).toBe('local');
    expect(profileNameFor({ CHAIN_ID: '71234' })).toBe('testnet');
    expect(profileNameFor({ CHAIN_ID: '1' })).toBe('testnet');
  });

  it('takes a named profile in any case and refuses unknown ones', () => {
    expect(profileNameFor({ NETWORK_PROFILE: ' Mainnet ' })).toBe('mainnet');
    expect(() => profileNameFor({ NETWORK_PROFILE: 'prod' })).toThrow(
      'NETWORK_PROFILE "prod" is not one of: local, testnet, mainnet',
    );
  });

  it('is more careful the more is at stake', () => {
    const { local, testnet, mainnet } = NETWORK_PROFILES;
    expect(local.confirmations).toBeLessThan(testnet.confirmations);
    expect(testnet.confirmations).toBeLessThan(mainnet.confirmations);
    expect(mainnet.confirmations).toBe(12);
    expect(mainnet.finalityTimeoutMs).toBeGreaterThan(testnet.finalityTimeoutMs);
    expect(mainnet.maxFeePerGasGwei).toBeGreaterThan(0);
    expect(mainnet.deploymentFile).toBe('prom-mainnet.json');
  });

  it('resolves the mainnet profile with its chain ids', () => {
    const profile = resolveNetworkProfile({
      NETWORK_PROFILE: 'mainnet',
      CHAIN_ID: '9001',
      PROM_MAINNET_CHAIN_ID: '9001',
    });

    expect(profile).toMatchObject({
      name: 'mainnet',
      chainId: 9001,
      expectedChainId: 9001,
      confirmations: 12,
      finalityTimeoutMs: 900_000,
      maxFeePerGasGwei: 50,
      maxPriorityFeePerGasGwei: 2,
    });
    expect(resolveNetworkProfile({ NETWORK_PROFILE: 'mainnet', CHAIN_ID: '9001' }).expectedChainId).toBeNull();
  });

  it('lets each number be overridden and ignores values that are not numbers', () => {
    const profile = resolveNetworkProfile({
      NETWORK_PROFILE: 'testnet',
      BLOCKCHAIN_CONFIRMATIONS: '10',
      TX_CONFIRMATION_TIMEOUT_MS: '60000',
      MAX_FEE_PER_GAS_GWEI: 'lots',
      MAX_PRIORITY_FEE_PER_GAS_GWEI: '-1',
    });

    expect(profile).toMatchObject({
      chainId: 71234,
      confirmations: 10,
      finalityTimeoutMs: 60_000,
      maxFeePerGasGwei: 5,
      maxPriorityFeePerGasGwei: 1,
    });
  });

  it('never waits for fewer than one confirmation', () => {
    expect(resolveNetworkProfile({ BLOCKCHAIN_CONFIRMATIONS: '0' }).confirmations).toBe(1);
  });
});
