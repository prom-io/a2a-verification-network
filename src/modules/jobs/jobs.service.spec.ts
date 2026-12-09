import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { JobStatus, VerdictMode, VerificationJob } from './entities/verification-job.entity';
import { JobsService } from './jobs.service';
import { PoliciesService } from '../policies/policies.service';

function build(env: Record<string, string> = {}) {
  const rows: VerificationJob[] = [];
  const repo = {
    create: jest.fn((data: Partial<VerificationJob>) => ({ ...data }) as VerificationJob),
    save: jest.fn(async (job: VerificationJob) => {
      if (!job.id) {
        job.id = `job-${rows.length + 1}`;
        rows.push(job);
      }
      return job;
    }),
    findOneBy: jest.fn(async (where: Partial<VerificationJob>) =>
      rows.find((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof VerificationJob] === value),
      ) ?? null,
    ),
    find: jest.fn(async () => rows),
    update: jest.fn(async (where: Partial<VerificationJob>, patch: Partial<VerificationJob>) => {
      const hit = rows.filter((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof VerificationJob] === value),
      );
      hit.forEach((row) => Object.assign(row, patch));
      return { affected: hit.length };
    }),
    findBy: jest.fn(async ({ status }: { status: JobStatus }) =>
      rows.filter((row) => row.status === status),
    ),
  };
  const config = {
    get: jest.fn((key: string, fallback?: unknown) => env[key] ?? fallback),
  };
  const policies = {
    pinFor: jest.fn(async (policyId: string, version?: number) =>
      policyId === dto.policyId ? { version: version ?? 3, contentHash: `0x${'cd'.repeat(32)}` } : null,
    ),
  };
  const service = new JobsService(
    repo as unknown as Repository<VerificationJob>,
    config as unknown as ConfigService,
    policies as unknown as PoliciesService,
  );
  return { service, rows, repo, policies };
}

const dto = {
  sessionId: '7f1f6f0e-5a0b-4f0e-9a43-0d5a4d7a3b11',
  requestHash: `0x${'11'.repeat(32)}`,
  policyId: '0e3a2f1c-6b7d-4c8e-9f10-2a3b4c5d6e7f',
};

describe('JobsService', () => {
  it('submits a pending job in instant mode by default', async () => {
    const { service } = build();

    const job = await service.submit(dto);

    expect(job).toMatchObject({
      status: JobStatus.PENDING,
      verdictMode: VerdictMode.INSTANT,
      resultHash: '',
      artifactsRef: null,
    });
  });

  it('pins the current policy version, or the one asked for', async () => {
    const { service, policies } = build();

    expect(await service.submit(dto)).toMatchObject({ policyVersion: 3, policyHash: `0x${'cd'.repeat(32)}` });
    expect((await service.submit({ ...dto, policyVersion: 1 })).policyVersion).toBe(1);
    expect(policies.pinFor).toHaveBeenLastCalledWith(dto.policyId, 1);
  });

  it('pins nothing for a policy this instance does not know', async () => {
    const { service } = build();

    const job = await service.submit({ ...dto, policyId: '9f9f9f9f-0000-4000-8000-000000000000' });

    expect(job).toMatchObject({ policyVersion: null, policyHash: null });
  });

  it('finds the jobs of a validator with a containment query on the committee', async () => {
    const { service, repo } = build();
    const query = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    (repo as unknown as { createQueryBuilder: jest.Mock }).createQueryBuilder = jest.fn(() => query);

    await service.findAssignedTo('v-7', { status: JobStatus.COMPLETED, limit: 5 });
    await service.findAssignedTo('v-8');

    expect(query.where).toHaveBeenCalledWith('job.assignedValidators @> CAST(:committee AS jsonb)', {
      committee: '["v-7"]',
    });
    expect(query.andWhere).toHaveBeenCalledTimes(1);
    expect(query.andWhere).toHaveBeenCalledWith('job.status = :status', { status: JobStatus.COMPLETED });
    expect(query.orderBy).toHaveBeenCalledWith('job.submittedAt', 'DESC');
    expect(query.limit.mock.calls).toEqual([[5], [50]]);
  });

  it('keeps the requested verdict mode', async () => {
    const { service } = build();

    const job = await service.submit({ ...dto, verdictMode: VerdictMode.COMMIT_REVEAL });

    expect(job.verdictMode).toBe(VerdictMode.COMMIT_REVEAL);
  });

  it('does not set phase deadlines for instant jobs', async () => {
    const { service } = build();
    const job = await service.submit(dto);

    const assigned = await service.assignValidators(job.id, ['v1', 'v2']);

    expect(assigned.status).toBe(JobStatus.ASSIGNED);
    expect(assigned.assignedValidators).toEqual(['v1', 'v2']);
    expect(assigned.commitDeadline).toBeUndefined();
    expect(assigned.revealDeadline).toBeUndefined();
  });

  it('starts the commit and reveal windows when the committee is assigned', async () => {
    const { service } = build();
    const job = await service.submit({ ...dto, verdictMode: VerdictMode.COMMIT_REVEAL });

    const before = Date.now();
    const assigned = await service.assignValidators(job.id, ['v1', 'v2', 'v3']);
    const after = Date.now();

    const commit = assigned.commitDeadline!.getTime();
    const reveal = assigned.revealDeadline!.getTime();
    expect(commit).toBeGreaterThanOrEqual(before + 300_000);
    expect(commit).toBeLessThanOrEqual(after + 300_000);
    expect(reveal - commit).toBe(300_000);
  });

  it('fixes the quorum rules and the committee stakes at assignment', async () => {
    const { service } = build({ 'quorum.weighting': 'stake', 'quorum.thresholdBps': '6667' });
    const job = await service.submit({ ...dto, verdictMode: VerdictMode.COMMIT_REVEAL });

    const assigned = await service.assignValidators(job.id, ['v1', 'v2', 'self-validator'], {
      v1: '1000',
      v2: '2000',
      unrelated: '5',
    });

    expect(assigned.committeeWeights).toEqual({ v1: '1000', v2: '2000' });
    expect(assigned.quorumWeighting).toBe('stake');
    expect(Number(assigned.quorumThresholdBps)).toBe(6667);
  });

  it('keeps a threshold the submitter asked for', async () => {
    const { service } = build({ 'quorum.thresholdBps': '5001' });
    const job = await service.submit({ ...dto, quorumThresholdBps: 9000 });
    expect(job.quorumThresholdBps).toBe(9000);

    const assigned = await service.assignValidators(job.id, ['v1']);

    expect(assigned.quorumThresholdBps).toBe(9000);
    expect(assigned.quorumWeighting).toBe('stake');
    expect(assigned.committeeWeights).toEqual({});
  });

  it('widens a committee and opens a fresh window from the given time', async () => {
    const { service } = build();
    const job = await service.submit({ ...dto, verdictMode: VerdictMode.COMMIT_REVEAL });
    await service.assignValidators(job.id, ['v1', 'v2'], { v1: '10', v2: '20' });
    const now = new Date('2026-05-01T12:00:00.000Z');

    const expanded = await service.expandCommittee(job.id, ['v3', 'v1', 'v4'], { v3: '30', v1: '99' }, now);

    expect(expanded).toMatchObject({
      assignedValidators: ['v1', 'v2', 'v3', 'v4'],
      committeeWeights: { v1: '10', v2: '20', v3: '30' },
      expandedFrom: 2,
      quorumExpansions: 1,
      status: JobStatus.IN_PROGRESS,
      commitDeadline: new Date('2026-05-01T12:05:00.000Z'),
      revealDeadline: new Date('2026-05-01T12:10:00.000Z'),
    });
  });

  it('looks for open commit-reveal rounds past their reveal deadline', async () => {
    const { service, repo } = build();
    const now = new Date('2026-05-01T12:00:00.000Z');

    await service.findExpiredRounds(now, 25);

    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ verdictMode: VerdictMode.COMMIT_REVEAL }),
        order: { revealDeadline: 'ASC' },
        take: 25,
      }),
    );
  });

  it('takes the phase lengths from the configuration', async () => {
    const { service } = build({ COMMIT_PHASE_SECONDS: '60', REVEAL_PHASE_SECONDS: '30' });
    const job = await service.submit({ ...dto, verdictMode: VerdictMode.COMMIT_REVEAL });

    const before = Date.now();
    const assigned = await service.assignValidators(job.id, ['v1']);

    expect(assigned.commitDeadline!.getTime()).toBeGreaterThanOrEqual(before + 60_000);
    expect(assigned.commitDeadline!.getTime()).toBeLessThan(before + 120_000);
    expect(assigned.revealDeadline!.getTime() - assigned.commitDeadline!.getTime()).toBe(30_000);
  });

  it('stamps the completion time on terminal statuses only', async () => {
    const { service } = build();
    const job = await service.submit(dto);

    expect((await service.updateStatus(job.id, JobStatus.IN_PROGRESS)).completedAt).toBeUndefined();
    expect((await service.updateStatus(job.id, JobStatus.FAILED)).completedAt).toBeInstanceOf(Date);
  });

  it('stores the offered fee and defaults to none', async () => {
    const { service } = build();

    expect((await service.submit(dto)).fee).toBe('0');
    expect((await service.submit({ ...dto, fee: '2500000000000000' })).fee).toBe('2500000000000000');
  });

  it('stores a public callback URL and refuses internal ones', async () => {
    const { service } = build();

    const job = await service.submit({ ...dto, callbackUrl: 'https://agent.example.org/hooks/verdict' });
    expect(job.callbackUrl).toBe('https://agent.example.org/hooks/verdict');
    expect((await service.submit(dto)).callbackUrl).toBeNull();

    await expect(
      service.submit({ ...dto, callbackUrl: 'http://169.254.169.254/latest/meta-data' }),
    ).rejects.toThrow('callbackUrl cannot be used');
    await expect(service.submit({ ...dto, callbackUrl: 'http://localhost:3002/jobs' })).rejects.toThrow(
      'not publicly routable',
    );
  });

  it('accepts internal callback URLs only when explicitly allowed', async () => {
    const { service } = build({ WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' });

    const job = await service.submit({ ...dto, callbackUrl: 'http://127.0.0.1:8080/hook' });

    expect(job.callbackUrl).toBe('http://127.0.0.1:8080/hook');
  });

  it('lets only one caller claim a pending job', async () => {
    const { service } = build();
    const job = await service.submit(dto);

    expect(await service.claimPending(job.id)).toBe(true);
    expect(await service.claimPending(job.id)).toBe(false);
    expect((await service.findOne(job.id)).status).toBe(JobStatus.ASSIGNED);
    expect(await service.claimPending('missing')).toBe(false);
  });

  it('filters the listing by status', async () => {
    const { service } = build();
    const first = await service.submit(dto);
    await service.submit({ ...dto, sessionId: 'c2b7a1f4-3d5e-4a6b-8c9d-0e1f2a3b4c5d' });
    await service.updateStatus(first.id, JobStatus.COMPLETED);

    expect(await service.findAll()).toHaveLength(2);
    expect(await service.findAll(JobStatus.COMPLETED)).toEqual([expect.objectContaining({ id: first.id })]);
    expect(await service.findBySessionId(dto.sessionId)).toMatchObject({ id: first.id });
  });

  it('reports an unknown job as not found', async () => {
    const { service } = build();

    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});
