import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { BlockchainService } from '../../common/blockchain/blockchain.service';
import { Verdict, VerdictOutcome } from './entities/verdict.entity';
import { VerdictsService } from './verdicts.service';

function build() {
  const verdict = {
    id: 'verdict-1',
    sessionId: 'session-1',
    jobId: 'job-1',
    outcome: VerdictOutcome.ACCEPT,
  } as Verdict;
  const repo = {
    findOneBy: jest.fn(async (where: Partial<Verdict>) =>
      Object.entries(where).every(([key, value]) => verdict[key as keyof Verdict] === value) ? verdict : null,
    ),
    find: jest.fn(async () => [verdict]),
  };
  const config = { get: jest.fn((_key: string, fallback?: unknown) => fallback) };
  const service = new VerdictsService(
    repo as unknown as Repository<Verdict>,
    {} as BlockchainService,
    config as unknown as ConfigService,
  );
  return { service, repo };
}

describe('VerdictsService lookups', () => {
  it('finds the verdict of a job, or reports none', async () => {
    const { service, repo } = build();

    expect(await service.findByJobId('job-1')).toMatchObject({ id: 'verdict-1' });
    expect(repo.findOneBy).toHaveBeenCalledWith({ jobId: 'job-1' });
    await expect(service.findByJobId('job-2')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('finds by session, strictly or optionally', async () => {
    const { service } = build();

    expect(await service.findOptionalBySessionId('session-2')).toBeNull();
    await expect(service.findBySessionId('session-2')).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.findBySessionId('session-1')).toMatchObject({ jobId: 'job-1' });
  });

  it('lists recent verdicts newest first and pages back with before', async () => {
    const { service, repo } = build();
    const before = new Date('2026-05-01T00:00:00.000Z');

    await service.findRecent(10);
    await service.findRecent(5, before);

    expect(repo.find).toHaveBeenNthCalledWith(1, { where: {}, order: { publishedAt: 'DESC' }, take: 10 });
    expect(repo.find).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { publishedAt: expect.objectContaining({ _type: 'lessThan', _value: before }) },
        take: 5,
      }),
    );
  });
});
