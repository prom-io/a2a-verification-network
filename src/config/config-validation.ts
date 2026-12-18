import { ethers } from 'ethers';
import { resolveNetworkProfile } from './network.config';
import { DEV_WEBHOOK_SECRET } from '../modules/webhooks/webhook-secrets';

/**
 * Startup validation of the environment.
 *
 * Wired into ConfigModule (`validate`), so it runs before any module is built:
 * with an unsafe mainnet configuration the process exits with a list of
 * everything that is wrong, instead of starting and publishing verdicts that
 * release real escrow with a development key, a default secret or a single
 * confirmation.
 *
 * Only the mainnet profile is held to these rules. `local` and `testnet` keep
 * the defaults that make a laptop setup painless, which are exactly the
 * values refused here.
 */

export interface ConfigViolation {
  variable: string;
  message: string;
}

type Env = Record<string, unknown>;

/** The mainnet profile's confirmations; an override may raise it, not lower it. */
export const MIN_MAINNET_CONFIRMATIONS = 12;
export const MIN_FINALITY_TIMEOUT_MS = 60_000;
export const MIN_SECRET_LENGTH = 32;
/** Throttle limits above this are the ones the e2e suites use, not production values. */
export const MAX_SHORT_THROTTLE_LIMIT = 1_000;

// Published everywhere; funds sent to these addresses are swept within seconds.
const DEV_MNEMONIC = 'test test test test test test test test test test test junk';
const DEV_KEY_COUNT = 10;
const DEFAULT_SECRETS = new Set([
  'dev-secret-change-me',
  'dev-csrf-secret-change-me',
  'ci-secret-not-used-outside-ci',
  'ci-csrf-not-used-outside-ci',
  DEV_WEBHOOK_SECRET,
]);
const DEFAULT_DATABASE_PASSWORDS = new Set(['postgres', 'password', 'admin', 'root']);
// anvil/hardhat, ganache, prom-testnet
const NON_MAINNET_CHAIN_IDS = new Set([31337, 1337, 71234]);
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|anvil|host\.docker\.internal)$/i;
const CONTRACT_VARIABLES = [
  'VALIDATOR_REGISTRY_ADDRESS',
  'POLICY_REGISTRY_ADDRESS',
  'VERDICT_REGISTRY_ADDRESS',
  'SLASHING_REWARDS_ADDRESS',
];

let devKeys: Set<string> | undefined;

/** Private keys of the well-known anvil/hardhat accounts, derived once. */
export function knownDevKeys(): Set<string> {
  if (!devKeys) {
    devKeys = new Set();
    for (let index = 0; index < DEV_KEY_COUNT; index += 1) {
      const path = `m/44'/60'/0'/0/${index}`;
      devKeys.add(ethers.HDNodeWallet.fromPhrase(DEV_MNEMONIC, undefined, path).privateKey.toLowerCase());
    }
  }
  return devKeys;
}

function text(env: Env, name: string): string {
  const value = env[name];
  return value === undefined || value === null ? '' : String(value).trim();
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Everything that makes this environment unsafe for mainnet; empty when it is fine. */
export function findUnsafeMainnetSettings(env: Env): ConfigViolation[] {
  const violations: ConfigViolation[] = [];
  const refuse = (variable: string, message: string) => violations.push({ variable, message });

  if (text(env, 'NODE_ENV') !== 'production') {
    refuse('NODE_ENV', 'must be "production" on mainnet');
  }

  // --- chain ---------------------------------------------------------------
  const chainId = Number(text(env, 'CHAIN_ID'));
  if (text(env, 'CHAIN_ID') === '' || !Number.isInteger(chainId) || chainId <= 0) {
    refuse('CHAIN_ID', 'must be set to the mainnet chain id');
  } else if (NON_MAINNET_CHAIN_IDS.has(chainId)) {
    refuse('CHAIN_ID', `${chainId} is a development or testnet chain id`);
  } else if (text(env, 'PROM_MAINNET_CHAIN_ID') === '') {
    refuse('PROM_MAINNET_CHAIN_ID', 'must be set; CHAIN_ID is checked against it');
  } else if (Number(text(env, 'PROM_MAINNET_CHAIN_ID')) !== chainId) {
    refuse('CHAIN_ID', `${chainId} is not PROM_MAINNET_CHAIN_ID (${text(env, 'PROM_MAINNET_CHAIN_ID')})`);
  }

  const rpcUrl = text(env, 'BLOCKCHAIN_RPC_URL');
  const rpcHost = hostOf(rpcUrl);
  if (rpcUrl === '' || rpcHost === null) {
    refuse('BLOCKCHAIN_RPC_URL', 'must be set to the mainnet RPC endpoint (the default is a local node)');
  } else if (!/^(https|wss):\/\//i.test(rpcUrl)) {
    refuse('BLOCKCHAIN_RPC_URL', 'must use https or wss: verdicts and receipts travel over this link');
  } else if (LOCAL_HOST.test(rpcHost)) {
    refuse('BLOCKCHAIN_RPC_URL', `"${rpcHost}" is a local node, not mainnet`);
  }

  const privateKey = text(env, 'BLOCKCHAIN_PRIVATE_KEY').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(privateKey)) {
    refuse(
      'BLOCKCHAIN_PRIVATE_KEY',
      'must be set to a 32-byte hex key (without it the anvil development key signs verdicts)',
    );
  } else if (knownDevKeys().has(privateKey)) {
    refuse('BLOCKCHAIN_PRIVATE_KEY', 'is a published anvil/hardhat development key');
  }

  const addresses = new Map<string, string>();
  for (const variable of CONTRACT_VARIABLES) {
    const address = text(env, variable);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      refuse(variable, 'must be set to the deployed contract address');
    } else if (/^0x0{40}$/.test(address)) {
      refuse(variable, 'is the zero address');
    } else if (addresses.has(address.toLowerCase())) {
      refuse(variable, `is the same address as ${addresses.get(address.toLowerCase())}`);
    } else {
      addresses.set(address.toLowerCase(), variable);
    }
  }

  const confirmations = text(env, 'BLOCKCHAIN_CONFIRMATIONS');
  if (confirmations !== '' && !(Number(confirmations) >= MIN_MAINNET_CONFIRMATIONS)) {
    refuse(
      'BLOCKCHAIN_CONFIRMATIONS',
      `must be at least ${MIN_MAINNET_CONFIRMATIONS} on mainnet: the payment rail settles on these verdicts`,
    );
  }
  const timeout = text(env, 'TX_CONFIRMATION_TIMEOUT_MS');
  if (timeout !== '' && !(Number(timeout) >= MIN_FINALITY_TIMEOUT_MS)) {
    refuse('TX_CONFIRMATION_TIMEOUT_MS', `must be at least ${MIN_FINALITY_TIMEOUT_MS} ms on mainnet`);
  }
  const feeCap = text(env, 'MAX_FEE_PER_GAS_GWEI');
  if (feeCap !== '' && !(Number(feeCap) > 0)) {
    refuse('MAX_FEE_PER_GAS_GWEI', 'must be above 0: the fee cap cannot be switched off on mainnet');
  }

  // --- secrets -------------------------------------------------------------
  const secret = (name: string, required: boolean) => {
    const value = text(env, name);
    if (value === '') {
      if (required) refuse(name, 'must be set (the built-in default is public)');
    } else if (DEFAULT_SECRETS.has(value)) {
      refuse(name, 'is a default value from the repository');
    } else if (value.length < MIN_SECRET_LENGTH) {
      refuse(name, `must be at least ${MIN_SECRET_LENGTH} characters`);
    }
  };
  secret('JWT_SECRET', true);
  secret('CSRF_SECRET', true);
  secret('WEBHOOK_SIGNING_SECRET', true);
  if (text(env, 'JWT_SECRET') !== '' && text(env, 'JWT_SECRET') === text(env, 'CSRF_SECRET')) {
    refuse('CSRF_SECRET', 'must differ from JWT_SECRET');
  }

  // --- webhooks and callbacks ----------------------------------------------
  if (text(env, 'WEBHOOK_ALLOW_PRIVATE_TARGETS') === 'true') {
    refuse(
      'WEBHOOK_ALLOW_PRIVATE_TARGETS',
      'lets any job submitter make the service call into its own network',
    );
  }
  const railUrl = text(env, 'PAYMENT_RAIL_CALLBACK_URL');
  if (railUrl !== '') {
    secret('PAYMENT_RAIL_CALLBACK_SECRET', true);
    if (!railUrl.toLowerCase().startsWith('https://')) {
      refuse('PAYMENT_RAIL_CALLBACK_URL', 'must use https: dispute outcomes move escrow');
    }
  }

  // --- database ------------------------------------------------------------
  const dbPassword = text(env, 'DATABASE_PASSWORD');
  if (dbPassword === '' || DEFAULT_DATABASE_PASSWORDS.has(dbPassword.toLowerCase())) {
    refuse('DATABASE_PASSWORD', 'must be set to a non-default password');
  }
  if (['', 'postgres'].includes(text(env, 'DATABASE_USER'))) {
    refuse('DATABASE_USER', 'must be a service role, not the postgres superuser');
  }
  if (text(env, 'DATABASE_SYNCHRONIZE') === 'true') {
    refuse('DATABASE_SYNCHRONIZE', 'schema sync can drop columns on boot; mainnet schema changes go through migrations');
  }

  // --- protocol ------------------------------------------------------------
  if (text(env, 'SLASHING_ENABLED') === 'false') {
    refuse('SLASHING_ENABLED', 'must not be disabled on mainnet: overturned verdicts would cost their signers nothing');
  }
  if (text(env, 'VALIDATOR_MIN_STAKE_WEI') === '') {
    refuse('VALIDATOR_MIN_STAKE_WEI', 'must be set explicitly for mainnet (the default is a development value)');
  }

  // --- http surface --------------------------------------------------------
  const origins = text(env, 'CORS_ORIGINS').split(',').map((origin) => origin.trim()).filter(Boolean);
  if (origins.length === 0) {
    refuse('CORS_ORIGINS', 'must list the allowed origins (the default is http://localhost:3000)');
  }
  for (const origin of origins) {
    const host = hostOf(origin);
    if (origin === '*' || host === null) refuse('CORS_ORIGINS', `"${origin}" is not an explicit origin`);
    else if (!origin.toLowerCase().startsWith('https://')) refuse('CORS_ORIGINS', `"${origin}" must use https`);
    else if (LOCAL_HOST.test(host)) refuse('CORS_ORIGINS', `"${origin}" is a local origin`);
  }
  if (text(env, 'HSTS_ENABLED') === 'false') {
    refuse('HSTS_ENABLED', 'must not be disabled on mainnet');
  }
  const shortLimit = text(env, 'THROTTLE_SHORT_LIMIT');
  if (shortLimit !== '' && Number(shortLimit) > MAX_SHORT_THROTTLE_LIMIT) {
    refuse('THROTTLE_SHORT_LIMIT', `${shortLimit} requests per second is a test value, not a rate limit`);
  }

  return violations;
}

/**
 * `validate` hook of ConfigModule.forRoot. Returns the config untouched or
 * throws with every violation listed, one per line.
 */
export function validateConfig(env: Env): Env {
  // Throws on an unknown NETWORK_PROFILE, whichever profile was meant.
  const profile = resolveNetworkProfile(env as Record<string, string | undefined>);
  if (profile.name !== 'mainnet') return env;

  const violations = findUnsafeMainnetSettings(env);
  if (violations.length > 0) {
    throw new Error(
      `Refusing to start with NETWORK_PROFILE=mainnet: ${violations.length} unsafe setting(s)\n` +
        violations.map(({ variable, message }) => `  - ${variable}: ${message}`).join('\n'),
    );
  }
  return env;
}
