import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { JobsService } from '../jobs/jobs.service';
import { ValidatorsService } from '../validators/validators.service';
import { VerdictsService } from '../verdicts/verdicts.service';
import { SlashingProposal } from './entities/slashing-proposal.entity';
import { RewardRecipient, RewardStatus, SlashingReward } from './entities/slashing-reward.entity';
import { SlashingRewardsService } from './slashing-rewards.service';

const ETHER = 10n ** 18n;
const proposal = {
  id: 'proposal-1',
  disputeId: 'dispute-1',
  sessionId: 'session-1',
  validatorId: 'liar-1',
  amount: ETHER.toString(),
} as SlashingProposal;

function build(options: { committee?: string[] | null; config?: Record<string, unknown> } = {}) {
  const committee =
    options.committee === undefined ? ['liar-1', 'liar-2', 'honest-1', 'honest-2', 'exited'] : options.committee;
  const registry: Record<string, { stake: string; isActive?: boolean; exitedAt?: Date | null }> = {
    'liar-1': { stake: (10n * ETHER).toString() },
    'liar-2': { stake: (10n * ETHER).toString() },
    'honest-1': { stake: (30n * ETHER).toString() },
    'honest-2': { stake: (10n * ETHER).toString() },
    exited: { stake: (50n * ETHER).toString(), isActive: false, exitedAt: new Date() },
  };

  const rows: SlashingReward[] = [];
  const repo = {
    create: jest.fn((data: Partial<SlashingReward>) => ({ ...data }) as SlashingReward),
    save: jest.fn(async (input: SlashingReward | SlashingReward[]) => {
      for (const row of Array.isArray(input) ? input : [input]) {
        if (!row.id) {
          row.id = `reward-${rows.length + 1}`;
          rows.push(row);
        }
      }
      return input;
    }),
    existsBy: jest.fn(async ({ proposalId }: { proposalId: string }) =>
      rows.some((row) => row.proposalId === proposalId),
    ),
    find: jest.fn(async ({ where }: { where: Partial<SlashingReward> }) =>
      rows.filter((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof SlashingReward] === value),
      ),
    ),
  };
  const jobs = {
    findOne: jest.fn(async (id: string) => {
      if (committee === null) throw new NotFoundException(`Job ${id} not found`);
      return { id, assignedValidators: committee };
    }),
  };
  const validators = {
    findByIds: jest.fn(async (ids: string[]) =>
      ids
        .filter((id) => id in registry)
        .map((id) => ({ id, address: `0x${id}`, isActive: true, exitedAt: null, ...registry[id] })),
    ),
  };
  const verdicts = {
    findOptionalBySessionId: jest.fn(async () => ({
      id: 'verdict-1',
      jobId: 'job-1',
      signatures: ['liar-1', 'liar-2'],
    })),
  };
  const config = { get: jest.fn((key: string, fallback?: unknown) => options.config?.[key] ?? fallback) };
  const service = new SlashingRewardsService(
    repo as unknown as Repository<SlashingReward>,
    jobs as unknown as JobsService,
    validators as unknown as ValidatorsService,
    verdicts as unknown as VerdictsService,
    config as unknown as ConfigService,
  );
  return { service, rows, validators, verdicts };
}

describe('SlashingRewardsService', () => {
  it('rewards the committee members that did not sign the overturned verdict', async () => {
    const { service, validators } = build();

    const plan = await service.plan(proposal, ETHER);

    expect(validators.findByIds).toHaveBeenCalledWith(['honest-1', 'honest-2', 'exited']);
    expect(plan.rewards).toEqual([
      { validatorId: 'honest-1', address: '0xhonest-1', amount: (3n * ETHER) / 8n },
      { validatorId: 'honest-2', address: '0xhonest-2', amount: ETHER / 8n },
    ]);
    expect(plan.treasury).toBe(ETHER / 2n);
  });

  it('uses the configured reward share', async () => {
    const { service } = build({ config: { SLASHING_REWARD_SHARE_BPS: '10000' } });

    expect((await service.plan(proposal, ETHER)).treasury).toBe(0n);
  });

  it('sends everything to the treasury when the job cannot be found or had no honest member', async () => {
    expect((await build({ committee: null }).service.plan(proposal, ETHER)).treasury).toBe(ETHER);
    expect((await build({ committee: ['liar-1', 'liar-2'] }).service.plan(proposal, ETHER)).rewards).toEqual(
      [],
    );
  });

  it('records one pending row per honest validator plus the treasury, once', async () => {
    const { service, rows } = build();
    const plan = await service.plan(proposal, ETHER);

    await service.record(proposal, plan);

    expect(rows.map(({ recipient, validatorId, amount, status }) => [recipient, validatorId, amount, status])).toEqual([
      [RewardRecipient.VALIDATOR, 'honest-1', ((3n * ETHER) / 8n).toString(), RewardStatus.PENDING],
      [RewardRecipient.VALIDATOR, 'honest-2', (ETHER / 8n).toString(), RewardStatus.PENDING],
      [RewardRecipient.TREASURY, null, (ETHER / 2n).toString(), RewardStatus.PENDING],
    ]);
    await expect(service.record(proposal, plan)).rejects.toBeInstanceOf(ConflictException);
  });

  it('marks the pending rewards of a proposal as paid', async () => {
    const { service } = build();
    await service.record(proposal, await service.plan(proposal, ETHER));
    const now = new Date('2026-07-01T00:00:00.000Z');
    const txHash = `0x${'ab'.repeat(32)}`;

    const paid = await service.markPaid(proposal.id, txHash, now);

    expect(paid).toHaveLength(3);
    expect(paid.every((reward) => reward.status === RewardStatus.PAID && reward.txHash === txHash)).toBe(true);
    expect(await service.list({ proposalId: proposal.id, status: RewardStatus.PENDING })).toEqual([]);
    expect(await service.list({ validatorId: 'honest-1' })).toHaveLength(1);
    await expect(service.markPaid(proposal.id, txHash)).rejects.toBeInstanceOf(NotFoundException);
  });
});
