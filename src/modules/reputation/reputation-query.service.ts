import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, LessThan, Repository } from 'typeorm';
import { EntityType, ReputationScore } from './entities/reputation-score.entity';
import { ReputationEvent } from './entities/reputation-event.entity';
import { ReputationService, ReputationView } from './reputation.service';
import {
  Distribution,
  describeDistribution,
  percentileRank,
  rankOf,
  sortAscending,
} from './percentiles';

export interface RankedReputation {
  entityId: string;
  entityType: EntityType;
  effectiveScore: number;
  rawScore: number;
  totalJobs: number;
  lastActivityAt: Date | null;
  /** 1 is the best score of its type; equal scores share a rank. */
  rank: number;
  /** Share of entities of the same type scoring lower, 0..100. */
  percentile: number;
}

export interface ReputationProfile extends ReputationView {
  rank: number;
  percentile: number;
  /** How many entities of the same type the rank is out of. */
  population: number;
}

export interface LeaderboardPage {
  entityType: EntityType;
  page: number;
  limit: number;
  total: number;
  items: RankedReputation[];
}

/**
 * Read-only views of reputation for anyone who wants to choose or check a
 * validator: one entity's standing among its peers, the ranking, the shape of
 * the distribution, and the observations behind a score.
 *
 * Rankings use the effective (time-decayed) score, computed as of the request:
 * the same reading committee selection uses. They are computed in memory over
 * one type at a time, which is fine for validator counts in the thousands.
 */
@Injectable()
export class ReputationQueryService {
  constructor(
    @InjectRepository(ReputationScore)
    private readonly scoreRepo: Repository<ReputationScore>,
    @InjectRepository(ReputationEvent)
    private readonly eventRepo: Repository<ReputationEvent>,
    private readonly reputationService: ReputationService,
  ) {}

  async profile(entityId: string, now = new Date()): Promise<ReputationProfile> {
    const view = await this.reputationService.findByEntityId(entityId, now);
    const population = await this.views(view.entityType, now);
    const sorted = sortAscending(population.map((peer) => peer.effectiveScore));
    return {
      ...view,
      rank: rankOf(sorted, view.effectiveScore),
      percentile: percentileRank(sorted, view.effectiveScore),
      population: sorted.length,
    };
  }

  async leaderboard(
    entityType: EntityType,
    page = 1,
    limit = 20,
    now = new Date(),
  ): Promise<LeaderboardPage> {
    const population = await this.views(entityType, now);
    const sorted = sortAscending(population.map((view) => view.effectiveScore));
    const ordered = [...population].sort(
      (a, b) => b.effectiveScore - a.effectiveScore || a.entityId.localeCompare(b.entityId),
    );
    const items = ordered.slice((page - 1) * limit, page * limit).map((view) => ({
      entityId: view.entityId,
      entityType: view.entityType,
      effectiveScore: view.effectiveScore,
      rawScore: view.rawScore,
      totalJobs: view.totalJobs,
      lastActivityAt: view.lastActivityAt,
      rank: rankOf(sorted, view.effectiveScore),
      percentile: percentileRank(sorted, view.effectiveScore),
    }));
    return { entityType, page, limit, total: ordered.length, items };
  }

  async distribution(
    entityType: EntityType,
    now = new Date(),
  ): Promise<Distribution & { entityType: EntityType }> {
    const population = await this.views(entityType, now);
    return {
      entityType,
      ...describeDistribution(sortAscending(population.map((view) => view.effectiveScore))),
    };
  }

  /** Observations newest first; `before` pages further back. */
  async history(entityId: string, limit = 50, before?: Date): Promise<ReputationEvent[]> {
    const where: FindOptionsWhere<ReputationEvent> = { entityId };
    if (before) where.observedAt = LessThan(before);
    const events = await this.eventRepo.find({ where, order: { observedAt: 'DESC' }, take: limit });
    if (events.length === 0 && !(await this.scoreRepo.existsBy({ entityId }))) {
      throw new NotFoundException(`Reputation for entity ${entityId} not found`);
    }
    return events;
  }

  private async views(entityType: EntityType, now: Date): Promise<ReputationView[]> {
    const rows = await this.scoreRepo.find({ where: { entityType } });
    return rows.map((row) => this.reputationService.toView(row, now));
  }
}
