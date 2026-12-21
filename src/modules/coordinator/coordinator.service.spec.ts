import { ServiceUnavailableException } from '@nestjs/common';
import { CoordinatorService, DEFAULT_COMMITTEE_SIZE } from './coordinator.service';
import { JobsService } from '../jobs/jobs.service';
import { EligibilityService } from '../eligibility/eligibility.service';
import { PauseService } from '../ops/pause.service';
import { VerdictsService } from '../verdicts/verdicts.service';
import { ReputationService } from '../reputation/reputation.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { JobStatus, VerdictMode } from '../jobs/entities/verification-job.entity';
import { StakingTier, selectWeighted } from '../validators/staking-tiers';

function build(
  eligible: Array<{ id: string; tier: StakingTier; weight: number; stake?: string }>,
  verdictMode = VerdictMode.INSTANT,
) {
  const job = {
    id: 'job-1',
    sessionId: 'session-1',
    requestHash: '0xrequest',
    resultHash: '',
    policyId: 'policy-1',
    status: JobStatus.PENDING,
    verdictMode,
  };
  const jobs = {
    findOne: jest.fn().mockResolvedValue(job),
    updateStatus: jest.fn().mockResolvedValue(job),
    assignValidators: jest.fn().mockResolvedValue(job),
  };
  const validators = { findEligible: jest.fn().mockResolvedValue(eligible) };
  const eligibility = {
    candidatesFor: jest.fn(async () => ({
      minScore: 0,
      excluded: 0,
      candidates: await validators.findEligible(),
    })),
  };
  const verdicts = {
    createAndPublish: jest.fn().mockResolvedValue({ id: 'verdict-1', txHash: undefined }),
  };
  const reputation = { recordForValidators: jest.fn().mockResolvedValue(undefined) };
  const webhooks = {
    notifyVerdict: jest.fn().mockResolvedValue(null),
    notifyJobFailed: jest.fn().mockResolvedValue(null),
  };
  const pause = {
    assertNotPaused: jest.fn((scope: string) => {
      if (pause.paused.includes(scope)) throw new ServiceUnavailableException(`${scope} is paused`);
    }),
    paused: [] as string[],
  };
  const service = new CoordinatorService(
    jobs as unknown as JobsService,
    eligibility as unknown as EligibilityService,
    verdicts as unknown as VerdictsService,
    reputation as unknown as ReputationService,
    webhooks as unknown as WebhooksService,
    pause as unknown as PauseService,
  );
  return { service, jobs, validators, eligibility, verdicts, reputation, webhooks, pause };
}

const pool = [
  { id: 'bronze-1', tier: StakingTier.BRONZE, weight: 1 },
  { id: 'bronze-2', tier: StakingTier.BRONZE, weight: 1 },
  { id: 'silver-1', tier: StakingTier.SILVER, weight: 2 },
  { id: 'gold-1', tier: StakingTier.GOLD, weight: 4 },
  { id: 'platinum-1', tier: StakingTier.PLATINUM, weight: 8 },
];

describe('CoordinatorService committee assignment', () => {
  it('draws a committee of the default size from the eligible validators', async () => {
    const { service, jobs } = build(pool);

    const selected = await service.assignValidators('job-1');

    expect(selected).toHaveLength(DEFAULT_COMMITTEE_SIZE);
    expect(new Set(selected).size).toBe(DEFAULT_COMMITTEE_SIZE);
    expect(jobs.assignValidators).toHaveBeenCalledWith('job-1', selected, {});
  });

  it('records the stakes of the drawn validators with the committee', async () => {
    const staked = pool.map((candidate, i) => ({ ...candidate, stake: `${(i + 1) * 1000}` }));
    const { service, jobs } = build(staked);

    const selected = await service.assignValidators('job-1', 5);

    expect(jobs.assignValidators).toHaveBeenCalledWith(
      'job-1',
      selected,
      Object.fromEntries(staked.map((candidate) => [candidate.id, candidate.stake])),
    );
  });

  it('seeds the draw with the job id so it can be recomputed', async () => {
    const { service } = build(pool);

    expect(await service.assignValidators('job-42')).toEqual(selectWeighted(pool, 3, 'job-42'));
    expect(await service.assignValidators('job-42')).toEqual(await service.assignValidators('job-42'));
  });

  it('favours higher tiers across many jobs', async () => {
    const { service } = build(pool);
    const seats: Record<string, number> = {};

    for (let i = 0; i < 400; i++) {
      for (const id of await service.assignValidators(`job-${i}`, 1)) {
        seats[id] = (seats[id] ?? 0) + 1;
      }
    }

    expect(seats['platinum-1']).toBeGreaterThan(seats['gold-1']);
    expect(seats['gold-1']).toBeGreaterThan(seats['silver-1']);
    expect(seats['silver-1']).toBeGreaterThan(seats['bronze-1']);
  });

  it('honours a requested committee size', async () => {
    const { service } = build(pool);

    expect(await service.assignValidators('job-1', 5)).toHaveLength(5);
  });

  it('falls back to the service itself when nobody is staked', async () => {
    const { service, jobs } = build([]);

    expect(await service.assignValidators('job-1')).toEqual(['self-validator']);
    expect(jobs.assignValidators).toHaveBeenCalledWith('job-1', ['self-validator'], {});
  });

  it('draws only from the validators the policy admits', async () => {
    const { service, eligibility } = build(pool);
    const admitted = pool.filter((candidate) => candidate.tier !== 'platinum');
    eligibility.candidatesFor.mockResolvedValue({ minScore: 0.8, excluded: 1, candidates: admitted });

    const selected = await service.assignValidators('job-1', 5);

    expect(eligibility.candidatesFor).toHaveBeenCalledWith(
      expect.objectContaining({ policyId: 'policy-1' }),
    );
    expect(selected).not.toContain('platinum-1');
    expect(selected).toHaveLength(4);
  });

  it('fails the job instead of issuing a verdict when nobody meets the reputation minimum', async () => {
    const { service, eligibility, jobs, verdicts, webhooks } = build(pool);
    eligibility.candidatesFor.mockResolvedValue({ minScore: 0.9, excluded: 5, candidates: [] });

    const result = await service.processJob('job-1');

    expect(result).toMatchObject({ outcome: 'failed', verdictId: null });
    expect(jobs.assignValidators).not.toHaveBeenCalled();
    expect(jobs.updateStatus).toHaveBeenCalledWith('job-1', JobStatus.FAILED);
    expect(verdicts.createAndPublish).not.toHaveBeenCalled();
    expect(webhooks.notifyJobFailed).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'job-1' }),
      'no staked validator meets the reputation minimum of the policy',
    );
  });

  it('touches nothing while verdict posting is paused', async () => {
    const { service, pause, jobs, verdicts } = build(pool);
    pause.paused.push('verdict_posting');

    await expect(service.processJob('job-1')).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(jobs.assignValidators).not.toHaveBeenCalled();
    expect(jobs.updateStatus).not.toHaveBeenCalled();
    expect(verdicts.createAndPublish).not.toHaveBeenCalled();
  });

  it('publishes the verdict with the assigned committee and completes the job', async () => {
    const { service, jobs, verdicts } = build(pool);

    const result = await service.processJob('job-1');

    const committee = selectWeighted(pool, 3, 'job-1');
    expect(verdicts.createAndPublish).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-1', sessionId: 'session-1', validatorIds: committee }),
    );
    expect(jobs.updateStatus).toHaveBeenLastCalledWith('job-1', JobStatus.COMPLETED);
    expect(result).toMatchObject({ jobId: 'job-1', verdictId: 'verdict-1', outcome: 'accept' });
  });

  it('credits the committee of a completed job in the reputation ledger', async () => {
    const { service, reputation } = build(pool);

    await service.processJob('job-1');

    expect(reputation.recordForValidators).toHaveBeenCalledWith(selectWeighted(pool, 3, 'job-1'), {
      accurate: true,
    });
  });

  it('does not record reputation for the placeholder validator', async () => {
    const { service, reputation } = build([]);

    await service.processJob('job-1');

    expect(reputation.recordForValidators).toHaveBeenCalledWith([], { accurate: true });
  });

  it('queues the verdict webhook for the submitter', async () => {
    const { service, webhooks } = build(pool);

    await service.processJob('job-1');

    expect(webhooks.notifyVerdict).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'job-1', sessionId: 'session-1' }),
      expect.objectContaining({ id: 'verdict-1' }),
    );
  });

  it('completes the job even when the webhook cannot be queued', async () => {
    const { service, webhooks, jobs } = build(pool);
    webhooks.notifyVerdict.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.processJob('job-1')).resolves.toMatchObject({ verdictId: 'verdict-1' });
    expect(jobs.updateStatus).toHaveBeenLastCalledWith('job-1', JobStatus.COMPLETED);
  });

  it('leaves a commit-reveal job to its committee instead of issuing a verdict', async () => {
    const { service, jobs, verdicts } = build(pool, VerdictMode.COMMIT_REVEAL);

    const result = await service.processJob('job-1');

    expect(result).toEqual({
      jobId: 'job-1',
      sessionId: 'session-1',
      outcome: 'pending',
      verdictId: null,
    });
    expect(verdicts.createAndPublish).not.toHaveBeenCalled();
    expect(jobs.updateStatus).toHaveBeenCalledTimes(1);
    expect(jobs.updateStatus).toHaveBeenCalledWith('job-1', JobStatus.IN_PROGRESS);
  });

  it('fails a commit-reveal job when there is nobody to vote', async () => {
    const { service, jobs, verdicts } = build([], VerdictMode.COMMIT_REVEAL);

    const result = await service.processJob('job-1');

    expect(result).toMatchObject({ outcome: 'failed', verdictId: null });
    expect(verdicts.createAndPublish).not.toHaveBeenCalled();
    expect(jobs.updateStatus).toHaveBeenCalledWith('job-1', JobStatus.FAILED);
  });

  it('reports quorum once the job is completed', async () => {
    const { service, jobs } = build(pool);

    expect(await service.checkQuorum('job-1')).toBe(false);
    jobs.findOne.mockResolvedValue({ id: 'job-1', status: JobStatus.COMPLETED });
    expect(await service.checkQuorum('job-1')).toBe(true);
  });
});
