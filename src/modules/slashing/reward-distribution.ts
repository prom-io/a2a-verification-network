export interface HonestValidator {
  id: string;
  address: string;
  stake: bigint;
}

export interface RewardShare {
  validatorId: string;
  address: string;
  amount: bigint;
}

export interface Distribution {
  /** Share of the slash set aside for honest validators. */
  pool: bigint;
  rewards: RewardShare[];
  /** Everything not paid to validators: the protocol share plus rounding dust. */
  treasury: bigint;
}

/**
 * Splits a slashed amount: `rewardShareBps` of it goes to the honest
 * validators of the job, pro rata to their stake, the rest to the treasury.
 *
 * Amounts are whole wei and always add up to the slashed amount; the
 * remainder of the pro-rata division goes to the treasury rather than to
 * whoever sorts first. With nobody to reward, the treasury takes everything.
 * Validators without stake share equally only when nobody has stake at all.
 */
export function distributeSlash(
  slashed: bigint,
  honest: HonestValidator[],
  rewardShareBps: number,
): Distribution {
  if (slashed <= 0n) return { pool: 0n, rewards: [], treasury: 0n };
  const bps = BigInt(Math.max(0, Math.min(10_000, Math.trunc(rewardShareBps))));
  const recipients = dedupe(honest);
  const pool = recipients.length === 0 ? 0n : (slashed * bps) / 10_000n;
  if (pool === 0n) return { pool: 0n, rewards: [], treasury: slashed };

  const totalStake = recipients.reduce((sum, validator) => sum + validator.stake, 0n);
  const weightOf = (validator: HonestValidator) => (totalStake > 0n ? validator.stake : 1n);
  const totalWeight = totalStake > 0n ? totalStake : BigInt(recipients.length);

  const rewards = recipients
    .map((validator) => ({
      validatorId: validator.id,
      address: validator.address,
      amount: (pool * weightOf(validator)) / totalWeight,
    }))
    .filter((reward) => reward.amount > 0n);
  const paid = rewards.reduce((sum, reward) => sum + reward.amount, 0n);
  return { pool, rewards, treasury: slashed - paid };
}

function dedupe(validators: HonestValidator[]): HonestValidator[] {
  const seen = new Set<string>();
  return validators.filter((validator) => {
    if (seen.has(validator.id)) return false;
    seen.add(validator.id);
    return true;
  });
}
