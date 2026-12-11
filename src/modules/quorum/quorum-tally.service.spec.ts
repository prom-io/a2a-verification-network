import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import { QuorumWeighting } from './quorum-tally';
import { QuorumTallyService, TallyableJob } from './quorum-tally.service';

const { ACCEPT, REJECT, PARTIAL } = VerdictOutcome;
const at = new Date('2026-01-01T00:00:00.000Z');

describe('QuorumTallyService', () => {
  const service = new QuorumTallyService();

  it('falls back to one vote per validator and a strict majority for jobs without rules', () => {
    const job = { assignedValidators: ['a', 'b', 'c'] } as TallyableJob;

    expect(service.rulesOf(job)).toEqual({
      weighting: QuorumWeighting.EQUAL,
      thresholdBps: 5001,
      weights: {},
    });
  });

  it('reads the rules recorded on the job', () => {
    const job: TallyableJob = {
      assignedValidators: ['a'],
      quorumWeighting: QuorumWeighting.STAKE,
      quorumThresholdBps: 6667,
      committeeWeights: { a: '5' },
    };

    expect(service.rulesOf(job)).toEqual({
      weighting: QuorumWeighting.STAKE,
      thresholdBps: 6667,
      weights: { a: '5' },
    });
  });

  it('counts revealed votes only and names the dissenters', () => {
    const job = { assignedValidators: ['a', 'b', 'c', 'd'] } as TallyableJob;
    const votes = [
      { validatorId: 'a', outcome: ACCEPT, revealedAt: at },
      { validatorId: 'b', outcome: ACCEPT, revealedAt: at },
      { validatorId: 'c', outcome: ACCEPT, revealedAt: at },
      { validatorId: 'd', outcome: REJECT, revealedAt: at },
      // Committed but never opened: no outcome, no weight.
      { validatorId: 'e', outcome: null, revealedAt: null },
    ];

    const tally = service.tally(job, votes);

    expect(tally.outcome).toBe(ACCEPT);
    expect(tally.counts).toEqual({ accept: 3, partial: 0, reject: 1 });
    expect(service.dissenters(votes, tally)).toEqual(['d']);
  });

  it('has no dissenters when nothing was decided', () => {
    const job = { assignedValidators: ['a', 'b'] } as TallyableJob;
    const votes = [
      { validatorId: 'a', outcome: ACCEPT, revealedAt: at },
      { validatorId: 'b', outcome: PARTIAL, revealedAt: at },
    ];

    const tally = service.tally(job, votes);

    expect(tally.outcome).toBeNull();
    expect(service.dissenters(votes, tally)).toEqual([]);
  });

  it('accepts votes from schemes without a reveal step', () => {
    const job = { assignedValidators: ['a', 'b', 'c'] } as TallyableJob;

    const tally = service.tally(job, [
      { validatorId: 'a', outcome: REJECT },
      { validatorId: 'b', outcome: REJECT },
    ]);

    expect(tally.outcome).toBe(REJECT);
  });
});
