import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { daysToMs } from './decay';
import { EntityType, ReputationScore } from './entities/reputation-score.entity';
import { ReputationEvent } from './entities/reputation-event.entity';
import { ReputationQueryService } from './reputation-query.service';
import { ReputationService } from './reputation.service';

const NOW = new Date('2026-06-01T00:00:00.000Z');

const score = (entityId: string, accuracy: string, overrides: Partial<ReputationScore> = {}) =>
  ({
    id: `rep-${entityId}`,
    entityId,
    entityType: EntityType.VALIDATOR,
    accuracy,
    uptime: '1.0000',
    disputeLossRate: '0.0000',
    totalJobs: 10,
    evidenceWeight: '10',
    lastActivityAt: NOW,
    lastUpdated: NOW,
    ...overrides,
  }) as ReputationScore;

function build() {
  // Composite scores: 0.5 * accuracy + 0.3 + 0.2 = 0.5 * accuracy + 0.5.
  const rows = [
    score('alpha', '1.0000'),
    score('bravo', '0.8000'),
    score('charlie', '0.8000'),
    score('delta', '0.2000'),
    // Perfect, but idle for a half-life: halfway back to the neutral 0.5.
    score('echo', '1.0000', { lastActivityAt: new Date(NOW.getTime() - daysToMs(30)) }),
    score('agent-1', '1.0000', { entityType: EntityType.AGENT }),
  ];
  const scoreRepo = {
    find: jest.fn(async ({ where }: { where: { entityType: EntityType } }) =>
      rows.filter((row) => row.entityType === where.entityType),
    ),
    findOneBy: jest.fn(async ({ entityId }: { entityId: string }) =>
      rows.find((row) => row.entityId === entityId) ?? null,
    ),
    existsBy: jest.fn(async ({ entityId }: { entityId: string }) =>
      rows.some((row) => row.entityId === entityId),
    ),
  };
  const events = [1, 2, 3, 4].map(
    (i) =>
      ({
        id: `event-${i}`,
        entityId: 'alpha',
        observedAt: new Date(NOW.getTime() - i * 3_600_000),
      }) as ReputationEvent,
  );
  const eventRepo = {
    find: jest.fn(
      async ({ where, take }: { where: { entityId: string; observedAt?: { value: Date } }; take: number }) =>
        events
          .filter((event) => event.entityId === where.entityId)
          .filter((event) => !where.observedAt || event.observedAt < where.observedAt.value)
          .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime())
          .slice(0, take),
    ),
  };
  const config = { get: jest.fn((_key: string, fallback?: unknown) => fallback) };
  const reputation = new ReputationService(
    scoreRepo as unknown as Repository<ReputationScore>,
    config as unknown as ConfigService,
    {} as Repository<ReputationEvent>,
  );
  const service = new ReputationQueryService(
    scoreRepo as unknown as Repository<ReputationScore>,
    eventRepo as unknown as Repository<ReputationEvent>,
    reputation,
  );
  return { service, eventRepo };
}

describe('ReputationQueryService', () => {
  it('ranks an entity among its own type by effective score', async () => {
    const { service } = build();

    const alpha = await service.profile('alpha', NOW);
    const charlie = await service.profile('charlie', NOW);
    const delta = await service.profile('delta', NOW);

    expect(alpha).toMatchObject({ effectiveScore: 1, rank: 1, percentile: 90, population: 5 });
    expect(charlie).toMatchObject({ effectiveScore: 0.9, rank: 2, percentile: 60 });
    expect(delta).toMatchObject({ effectiveScore: 0.6, rank: 5, percentile: 10 });
  });

  it('ranks with the decayed score, so an idle record slips down', async () => {
    const { service } = build();

    expect(await service.profile('echo', NOW)).toMatchObject({ effectiveScore: 0.75, rank: 4 });
  });

  it('pages through the leaderboard best first, ties in id order', async () => {
    const { service } = build();

    const first = await service.leaderboard(EntityType.VALIDATOR, 1, 3, NOW);
    const second = await service.leaderboard(EntityType.VALIDATOR, 2, 3, NOW);

    expect(first.total).toBe(5);
    expect(first.items.map((item) => [item.entityId, item.rank])).toEqual([
      ['alpha', 1],
      ['bravo', 2],
      ['charlie', 2],
    ]);
    expect(second.items.map((item) => item.entityId)).toEqual(['echo', 'delta']);
    expect((await service.leaderboard(EntityType.AGENT, 1, 10, NOW)).items).toHaveLength(1);
  });

  it('describes the distribution of one type', async () => {
    const { service } = build();

    expect(await service.distribution(EntityType.VALIDATOR, NOW)).toMatchObject({
      entityType: EntityType.VALIDATOR,
      count: 5,
      min: 0.6,
      max: 1,
      p50: 0.9,
    });
  });

  it('returns the history newest first and pages back with before', async () => {
    const { service } = build();

    const latest = await service.history('alpha', 2);
    const older = await service.history('alpha', 2, latest[1].observedAt);

    expect(latest.map((event) => event.id)).toEqual(['event-1', 'event-2']);
    expect(older.map((event) => event.id)).toEqual(['event-3', 'event-4']);
  });

  it('returns an empty history for a known entity and 404 for an unknown one', async () => {
    const { service } = build();

    expect(await service.history('bravo')).toEqual([]);
    await expect(service.history('nobody')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.profile('nobody', NOW)).rejects.toBeInstanceOf(NotFoundException);
  });
});
