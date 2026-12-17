import { registerAs } from '@nestjs/config';

export type NetworkProfileName = 'local' | 'testnet' | 'mainnet';

export interface NetworkProfile {
  name: NetworkProfileName;
  /** Chain the profile is meant for; null when it has to come from CHAIN_ID. */
  expectedChainId: number | null;
  /** Blocks on top of a verdict transaction before it counts as final. */
  confirmations: number;
  /** Ceiling on the wait for those blocks; 0 waits as long as the default allows. */
  finalityTimeoutMs: number;
  /** Refuse to post while the network asks for more than this; 0 disables the cap. */
  maxFeePerGasGwei: number;
  maxPriorityFeePerGasGwei: number;
  /** Pinned addresses under deployments/, if the profile has any. */
  deploymentFile: string | null;
}

export const LOCAL_CHAIN_IDS = [31337, 1337];
export const PROM_TESTNET_CHAIN_ID = 71234;

/**
 * Network profiles; NETWORK_PROFILE picks one.
 *
 *   local    anvil: one block is final, nothing is capped.
 *   testnet  prom-testnet: six confirmations, five-minute ceiling, fees capped
 *            at testnet levels.
 *   mainnet  verdicts settle real money. Twelve confirmations before a verdict
 *            counts as final (the payment rail settles on it, and a verdict a
 *            reorg removes cannot be un-settled), a fifteen-minute ceiling on
 *            the wait, and a fee cap so a gas spike delays verdict posting
 *            instead of draining the signer.
 *
 * Without NETWORK_PROFILE the profile follows CHAIN_ID: local chain ids are
 * local, anything else is treated as testnet. Mainnet is never inferred; it
 * has to be asked for.
 *
 * The numbers can be overridden one by one (BLOCKCHAIN_CONFIRMATIONS,
 * TX_CONFIRMATION_TIMEOUT_MS, MAX_FEE_PER_GAS_GWEI,
 * MAX_PRIORITY_FEE_PER_GAS_GWEI); the startup validation refuses overrides
 * that make mainnet less careful than its profile.
 */
export const NETWORK_PROFILES: Record<NetworkProfileName, NetworkProfile> = {
  local: {
    name: 'local',
    expectedChainId: null,
    confirmations: 1,
    finalityTimeoutMs: 60_000,
    maxFeePerGasGwei: 0,
    maxPriorityFeePerGasGwei: 0,
    deploymentFile: null,
  },
  testnet: {
    name: 'testnet',
    expectedChainId: PROM_TESTNET_CHAIN_ID,
    confirmations: 6,
    finalityTimeoutMs: 300_000,
    maxFeePerGasGwei: 5,
    maxPriorityFeePerGasGwei: 1,
    deploymentFile: 'prom-testnet.json',
  },
  mainnet: {
    name: 'mainnet',
    expectedChainId: null,
    confirmations: 12,
    finalityTimeoutMs: 900_000,
    maxFeePerGasGwei: 50,
    maxPriorityFeePerGasGwei: 2,
    deploymentFile: 'prom-mainnet.json',
  },
};

type Env = Record<string, string | undefined>;

function numberFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function profileNameFor(env: Env): NetworkProfileName {
  const explicit = env.NETWORK_PROFILE?.trim().toLowerCase();
  if (explicit) {
    if (!(explicit in NETWORK_PROFILES)) {
      // An unknown profile must not quietly become one with a single confirmation.
      throw new Error(
        `NETWORK_PROFILE "${env.NETWORK_PROFILE}" is not one of: ${Object.keys(NETWORK_PROFILES).join(', ')}`,
      );
    }
    return explicit as NetworkProfileName;
  }
  const chainId = Number(env.CHAIN_ID ?? 31337);
  return LOCAL_CHAIN_IDS.includes(chainId) ? 'local' : 'testnet';
}

export function resolveNetworkProfile(env: Env = process.env): NetworkProfile & { chainId: number } {
  const base = NETWORK_PROFILES[profileNameFor(env)];
  const chainId = Number(env.CHAIN_ID ?? base.expectedChainId ?? 31337);
  return {
    ...base,
    expectedChainId: base.name === 'mainnet' ? numberFromEnv(env.PROM_MAINNET_CHAIN_ID, 0) || null : base.expectedChainId,
    chainId,
    confirmations: Math.max(1, Math.floor(numberFromEnv(env.BLOCKCHAIN_CONFIRMATIONS, base.confirmations))),
    finalityTimeoutMs: Math.floor(numberFromEnv(env.TX_CONFIRMATION_TIMEOUT_MS, base.finalityTimeoutMs)),
    maxFeePerGasGwei: numberFromEnv(env.MAX_FEE_PER_GAS_GWEI, base.maxFeePerGasGwei),
    maxPriorityFeePerGasGwei: numberFromEnv(
      env.MAX_PRIORITY_FEE_PER_GAS_GWEI,
      base.maxPriorityFeePerGasGwei,
    ),
  };
}

export default registerAs('network', () => resolveNetworkProfile());
