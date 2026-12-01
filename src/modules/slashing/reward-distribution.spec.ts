import { distributeSlash } from './reward-distribution';

const ETHER = 10n ** 18n;
const honest = (id: string, stake: bigint) => ({ id, address: `0x${id}`, stake });

describe('distributeSlash', () => {
  it('gives the reward share to honest validators pro rata to stake', () => {
    const result = distributeSlash(
      10n * ETHER,
      [honest('a', 30n * ETHER), honest('b', 10n * ETHER)],
      5000,
    );

    expect(result.pool).toBe(5n * ETHER);
    expect(result.rewards).toEqual([
      { validatorId: 'a', address: '0xa', amount: (15n * ETHER) / 4n },
      { validatorId: 'b', address: '0xb', amount: (5n * ETHER) / 4n },
    ]);
    expect(result.treasury).toBe(5n * ETHER);
  });

  it('always adds up to the slashed amount, sending rounding dust to the treasury', () => {
    const result = distributeSlash(100n, [honest('a', 1n), honest('b', 1n), honest('c', 1n)], 5000);

    expect(result.rewards.map((reward) => reward.amount)).toEqual([16n, 16n, 16n]);
    expect(result.treasury).toBe(52n);
    expect(result.rewards.reduce((sum, r) => sum + r.amount, 0n) + result.treasury).toBe(100n);
  });

  it('gives everything to the treasury when nobody was honest', () => {
    expect(distributeSlash(ETHER, [], 5000)).toEqual({ pool: 0n, rewards: [], treasury: ETHER });
  });

  it('splits equally when no honest validator has stake', () => {
    const result = distributeSlash(90n, [honest('a', 0n), honest('b', 0n)], 10_000);

    expect(result.rewards.map((reward) => reward.amount)).toEqual([45n, 45n]);
    expect(result.treasury).toBe(0n);
  });

  it('leaves out validators whose share rounds to nothing', () => {
    const result = distributeSlash(10n, [honest('whale', ETHER), honest('dust', 1n)], 10_000);

    expect(result.rewards).toEqual([{ validatorId: 'whale', address: '0xwhale', amount: 9n }]);
    // 10 * 10^18 / (10^18 + 1) rounds down to 9; the last wei stays with the treasury.
    expect(result.treasury).toBe(1n);
  });

  it('counts a validator listed twice once', () => {
    const result = distributeSlash(100n, [honest('a', 1n), honest('a', 1n)], 10_000);

    expect(result.rewards).toEqual([{ validatorId: 'a', address: '0xa', amount: 100n }]);
  });

  it('clamps the share and ignores an empty slash', () => {
    expect(distributeSlash(100n, [honest('a', 1n)], 20_000).pool).toBe(100n);
    expect(distributeSlash(100n, [honest('a', 1n)], -5).treasury).toBe(100n);
    expect(distributeSlash(0n, [honest('a', 1n)], 5000)).toEqual({ pool: 0n, rewards: [], treasury: 0n });
  });
});
