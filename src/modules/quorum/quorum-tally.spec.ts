import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import {
  QuorumRules,
  QuorumWeighting,
  isValidThreshold,
  memberWeights,
  requiredWeight,
  tallyReveals,
  tallyRound,
  tallyWeighted,
} from './quorum-tally';

const { ACCEPT, PARTIAL, REJECT } = VerdictOutcome;
const ETHER = 10n ** 18n;
const eth = (n: number) => (BigInt(n) * ETHER).toString();

const stakeRules = (weights: Record<string, string>, thresholdBps = 5001): QuorumRules => ({
  weighting: QuorumWeighting.STAKE,
  thresholdBps,
  weights,
});

describe('requiredWeight', () => {
  it('is the threshold share of the total, rounded up', () => {
    expect(requiredWeight(3n, 5001)).toBe(2n);
    expect(requiredWeight(4n, 5001)).toBe(3n);
    expect(requiredWeight(5n, 6667)).toBe(4n);
    expect(requiredWeight(3n, 10_000)).toBe(3n);
    expect(requiredWeight(12n * ETHER, 5001)).toBe(6_001_200_000_000_000_000n);
  });

  it('never asks for less than one unit', () => {
    expect(requiredWeight(0n, 5001)).toBe(1n);
    expect(requiredWeight(1n, 5001)).toBe(1n);
  });
});

describe('isValidThreshold', () => {
  it('accepts strict majorities up to unanimity only', () => {
    expect(isValidThreshold(5001)).toBe(true);
    expect(isValidThreshold(10_000)).toBe(true);
    expect(isValidThreshold(5000)).toBe(false);
    expect(isValidThreshold(10_001)).toBe(false);
    expect(isValidThreshold(6666.5)).toBe(false);
  });
});

describe('memberWeights', () => {
  it('uses the recorded stakes and gives unrecorded members no weight', () => {
    const weights = memberWeights(['a', 'b', 'c'], stakeRules({ a: eth(5), b: eth(1) }));

    expect([...weights]).toEqual([
      ['a', 5n * ETHER],
      ['b', ETHER],
      ['c', 0n],
    ]);
  });

  it('falls back to one vote each when no stake was recorded', () => {
    expect([...memberWeights(['a', 'b'], stakeRules({}))]).toEqual([
      ['a', 1n],
      ['b', 1n],
    ]);
  });

  it('ignores stakes under equal weighting and counts a seat once', () => {
    const rules = { ...stakeRules({ a: eth(100) }), weighting: QuorumWeighting.EQUAL };

    expect([...memberWeights(['a', 'b', 'a'], rules)]).toEqual([
      ['a', 1n],
      ['b', 1n],
    ]);
  });
});

describe('tallyWeighted', () => {
  const committee = ['whale', 'small-1', 'small-2'];
  const weights = { whale: eth(10), 'small-1': eth(1), 'small-2': eth(1) };

  it('lets the larger stake carry the round under stake weighting', () => {
    const tally = tallyWeighted(
      [
        { validatorId: 'whale', outcome: ACCEPT },
        { validatorId: 'small-1', outcome: REJECT },
        { validatorId: 'small-2', outcome: REJECT },
      ],
      committee,
      stakeRules(weights),
    );

    expect(tally).toMatchObject({
      outcome: ACCEPT,
      supporters: ['whale'],
      weighting: QuorumWeighting.STAKE,
      totalWeight: eth(12),
      weights: { accept: eth(10), partial: '0', reject: eth(2) },
    });
  });

  it('counts heads under equal weighting', () => {
    const tally = tallyWeighted(
      [
        { validatorId: 'whale', outcome: ACCEPT },
        { validatorId: 'small-1', outcome: REJECT },
        { validatorId: 'small-2', outcome: REJECT },
      ],
      committee,
      { ...stakeRules(weights), weighting: QuorumWeighting.EQUAL },
    );

    expect(tally.outcome).toBe(REJECT);
    expect(tally.supporters).toEqual(['small-1', 'small-2']);
    expect(tally.requiredWeight).toBe('2');
  });

  it('raises the bar with the threshold', () => {
    const votes = [
      { validatorId: 'whale', outcome: ACCEPT },
      { validatorId: 'small-1', outcome: ACCEPT },
    ];

    // 11 of 12 ether is 91.7%: enough for a two-thirds quorum, not for 95%.
    expect(tallyWeighted(votes, committee, stakeRules(weights, 6667)).outcome).toBe(ACCEPT);
    expect(tallyWeighted(votes, committee, stakeRules(weights, 9500)).outcome).toBeNull();
  });

  it('keeps silent members in the denominator', () => {
    const tally = tallyWeighted(
      [{ validatorId: 'small-1', outcome: PARTIAL }],
      committee,
      stakeRules(weights),
    );

    expect(tally.outcome).toBeNull();
    expect(tally.supporters).toEqual([]);
    expect(tally.weights.partial).toBe(eth(1));
  });

  it('gives votes from outside the committee and repeated votes no weight', () => {
    const tally = tallyWeighted(
      [
        { validatorId: 'small-1', outcome: REJECT },
        { validatorId: 'small-1', outcome: REJECT },
        { validatorId: 'small-1', outcome: ACCEPT },
        { validatorId: 'outsider', outcome: REJECT },
      ],
      committee,
      stakeRules({ ...weights, outsider: eth(1000) }),
    );

    expect(tally.weights.reject).toBe(eth(1));
    expect(tally.weights.accept).toBe('0');
    expect(tally.outcome).toBeNull();
  });

  it('can be decided by a committee whose stakes were never recorded', () => {
    const tally = tallyWeighted(
      [
        { validatorId: 'a', outcome: ACCEPT },
        { validatorId: 'b', outcome: ACCEPT },
      ],
      ['a', 'b', 'c'],
      stakeRules({}),
    );

    expect(tally.outcome).toBe(ACCEPT);
    expect(tally.totalWeight).toBe('3');
  });
});

describe('tallyReveals', () => {
  const vote = (validatorId: string, outcome: VerdictOutcome) => ({ validatorId, outcome });

  it('needs more than half of the committee for an outcome', () => {
    expect(tallyReveals([], 3).quorum).toBe(2);
    expect(tallyReveals([], 4).quorum).toBe(3);
    expect(tallyReveals([], 5).quorum).toBe(3);
    expect(tallyReveals([], 1).quorum).toBe(1);
  });

  it('names the majority outcome and the validators behind it', () => {
    const tally = tallyReveals(
      [
        vote('a', VerdictOutcome.ACCEPT),
        vote('b', VerdictOutcome.REJECT),
        vote('c', VerdictOutcome.ACCEPT),
      ],
      3,
    );

    expect(tally.outcome).toBe(VerdictOutcome.ACCEPT);
    expect(tally.supporters).toEqual(['a', 'c']);
    expect(tally.counts).toEqual({ accept: 2, partial: 0, reject: 1 });
  });

  it('has no outcome on a split vote', () => {
    const tally = tallyReveals(
      [
        vote('a', VerdictOutcome.ACCEPT),
        vote('b', VerdictOutcome.REJECT),
        vote('c', VerdictOutcome.PARTIAL),
      ],
      3,
    );

    expect(tally.outcome).toBeNull();
    expect(tally.supporters).toEqual([]);
  });

  it('counts silent validators against the quorum', () => {
    // Two of five revealed and agree, but two is not a majority of five.
    const tally = tallyReveals(
      [vote('a', VerdictOutcome.ACCEPT), vote('b', VerdictOutcome.ACCEPT)],
      5,
    );

    expect(tally.outcome).toBeNull();
    expect(tally.quorum).toBe(3);
  });
});

describe('tallyRound', () => {
  it('reports the head count but decides by weight', () => {
    const tally = tallyRound(
      [
        { validatorId: 'whale', outcome: ACCEPT },
        { validatorId: 'small', outcome: REJECT },
        { validatorId: 'other', outcome: REJECT },
      ],
      ['whale', 'small', 'other'],
      stakeRules({ whale: eth(10), small: eth(1), other: eth(1) }),
    );

    expect(tally.counts).toEqual({ accept: 1, partial: 0, reject: 2 });
    expect(tally.outcome).toBe(ACCEPT);
    expect(tally.supporters).toEqual(['whale']);
    expect(tally.quorum).toBe(2);
    expect(tally.weighted.totalWeight).toBe(eth(12));
  });

  it('turns the threshold into a head count for display', () => {
    expect(tallyRound([], ['a', 'b', 'c', 'd', 'e'], { ...stakeRules({}), thresholdBps: 8000 }).quorum).toBe(4);
  });
});
