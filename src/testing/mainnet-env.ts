/**
 * A mainnet environment with nothing wrong with it. Specs start from this and
 * break one thing at a time, so each test shows exactly which setting it is
 * about. The values are made up: the chain id and the hosts do not exist.
 */
export const SAFE_MAINNET_ENV: Readonly<Record<string, string>> = Object.freeze({
  NODE_ENV: 'production',
  NETWORK_PROFILE: 'mainnet',
  CHAIN_ID: '8800',
  PROM_MAINNET_CHAIN_ID: '8800',
  BLOCKCHAIN_RPC_URL: 'https://rpc.mainnet.example/v1/key',
  BLOCKCHAIN_PRIVATE_KEY: '0x' + '4f'.repeat(32),
  VALIDATOR_REGISTRY_ADDRESS: '0x' + 'a1'.repeat(20),
  POLICY_REGISTRY_ADDRESS: '0x' + 'a2'.repeat(20),
  VERDICT_REGISTRY_ADDRESS: '0x' + 'a3'.repeat(20),
  SLASHING_REWARDS_ADDRESS: '0x' + 'a4'.repeat(20),
  JWT_SECRET: 'j'.repeat(48),
  CSRF_SECRET: 'c'.repeat(48),
  WEBHOOK_SIGNING_SECRET: 'w'.repeat(48),
  DATABASE_USER: 'verification_service',
  DATABASE_PASSWORD: 'S3cure-and-long-database-password',
  VALIDATOR_MIN_STAKE_WEI: '32000000000000000000',
  CORS_ORIGINS: 'https://console.example,https://ops.example',
});
