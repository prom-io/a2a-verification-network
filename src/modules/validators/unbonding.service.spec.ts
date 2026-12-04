import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { StakeWithdrawal, WithdrawalStatus } from './entities/stake-withdrawal.entity';
import { UnbondingService } from './unbonding.service';
import { ValidatorsService } from './validators.service';

const ETHER = 10n ** 18n;
const NOW = new Date('2026-05-01T12:00:00.000Z');
const hoursLater = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

function build(settings: Record<string, unknown> = {}) {
  const validators: Record<string, { id: string; stake: string; isActive: boolean; exitedAt: Date | null }> = {
    v1: { id: 'v1', stake: (10n * ETHER).toString(), isActive: true, exitedAt: null },
  };
  const validatorsService = {
    findOne: jest.fn(async (id: string) => {
      if (!validators[id]) throw new NotFoundException(`Validator ${id} not found`);
      return { ...validators[id] };
    }),
    updateStake: jest.fn(async (id: string, stake: string) => {
      validators[id].stake = stake;
      return validators[id];
    }),
    exit: jest.fn(async (id: string) => {
      validators[id].isActive = false;
      validators[id].exitedAt = NOW;
      return validators[id];
    }),
  };

  const rows: StakeWithdrawal[] = [];
  let clock = 0;
  const repo = {
    create: jest.fn((data: Partial<StakeWithdrawal>) => ({ ...data }) as StakeWithdrawal),
    save: jest.fn(async (row: StakeWithdrawal) => {
      if (!row.id) {
        row.id = `w${rows.length + 1}`;
        row.requestedAt = new Date(NOW.getTime() + clock++);
        rows.push(row);
      }
      return row;
    }),
    findOneBy: jest.fn(
      async ({ id, validatorId }: { id: string; validatorId: string }) =>
        rows.find((row) => row.id === id && row.validatorId === validatorId) ?? null,
    ),
    find: jest.fn(
      async ({
        where,
        order,
      }: {
        where: { validatorId?: string; status?: WithdrawalStatus; releaseAt?: { value: Date } };
        order?: Record<string, 'ASC' | 'DESC'>;
      }) => {
        const hit = rows.filter(
          (row) =>
            (where.validatorId === undefined || row.validatorId === where.validatorId) &&
            (where.status === undefined || row.status === where.status) &&
            (where.releaseAt === undefined || row.releaseAt <= where.releaseAt.value),
        );
        return order?.requestedAt === 'DESC'
          ? hit.sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())
          : hit;
      },
    ),
  };
  const config = {
    get: jest.fn((key: string, fallback?: unknown) => settings[key] ?? fallback),
  };
  const service = new UnbondingService(
    repo as unknown as Repository<StakeWithdrawal>,
    validatorsService as unknown as ValidatorsService,
    config as unknown as ConfigService,
  );
  return { service, validators, validatorsService, rows };
}

describe('UnbondingService withdrawals', () => {
  it('takes the amount off the bonded stake at once and releases it after the period', async () => {
    const { service, validators } = build();

    const withdrawal = await service.requestWithdrawal('v1', (4n * ETHER).toString(), NOW);

    expect(validators.v1.stake).toBe((6n * ETHER).toString());
    expect(withdrawal).toMatchObject({
      status: WithdrawalStatus.UNBONDING,
      amount: (4n * ETHER).toString(),
      requestedAmount: (4n * ETHER).toString(),
      releaseAt: hoursLater(168),
    });

    expect(await service.releaseDue(hoursLater(167))).toEqual([]);
    const released = await service.releaseDue(hoursLater(168));
    expect(released.map((w) => w.status)).toEqual([WithdrawalStatus.RELEASED]);
    expect(released[0].releasedAt).toEqual(hoursLater(168));
  });

  it('uses the configured unbonding period', async () => {
    const { service } = build({ UNBONDING_PERIOD_HOURS: '24' });

    const withdrawal = await service.requestWithdrawal('v1', ETHER.toString(), NOW);

    expect(withdrawal.releaseAt).toEqual(hoursLater(24));
  });

  it('refuses more than is bonded and a remainder below the minimum stake', async () => {
    const { service } = build();

    await expect(service.requestWithdrawal('v1', (11n * ETHER).toString(), NOW)).rejects.toThrow(
      'has only',
    );
    await expect(
      service.requestWithdrawal('v1', (10n * ETHER - ETHER / 2n).toString(), NOW),
    ).rejects.toThrow('below the minimum');
    await expect(service.requestWithdrawal('v1', '0', NOW)).rejects.toThrow('positive');
    await expect(service.requestWithdrawal('v1', (10n * ETHER).toString(), NOW)).resolves.toBeDefined();
  });

  it('bonds a cancelled withdrawal again, once', async () => {
    const { service, validators } = build();
    const withdrawal = await service.requestWithdrawal('v1', (4n * ETHER).toString(), NOW);

    const cancelled = await service.cancel('v1', withdrawal.id, hoursLater(1));

    expect(cancelled).toMatchObject({ status: WithdrawalStatus.CANCELLED, cancelledAt: hoursLater(1) });
    expect(validators.v1.stake).toBe((10n * ETHER).toString());
    await expect(service.cancel('v1', withdrawal.id)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.cancel('v1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('queues the whole stake on exit and does not let it be bonded again', async () => {
    const { service, validators, validatorsService } = build();

    await service.exit('v1', NOW);

    expect(validatorsService.exit).toHaveBeenCalledWith('v1');
    expect(validators.v1.stake).toBe('0');
    const position = await service.position('v1');
    expect(position).toMatchObject({ bonded: '0', unbonding: (10n * ETHER).toString(), released: '0' });
    await expect(service.cancel('v1', position.withdrawals[0].id)).rejects.toThrow('has exited');
  });

  it('exits a validator without stake without queueing anything', async () => {
    const { service, validators, rows } = build();
    validators.v1.stake = '0';

    await service.exit('v1', NOW);

    expect(rows).toHaveLength(0);
  });
});

describe('UnbondingService slashing', () => {
  it('takes from the most recent unbonding withdrawals first', async () => {
    const { service, rows } = build();
    await service.requestWithdrawal('v1', (2n * ETHER).toString(), NOW);
    await service.requestWithdrawal('v1', (3n * ETHER).toString(), NOW);

    const taken = await service.slashUnbonding('v1', 4n * ETHER);

    expect(taken).toBe(4n * ETHER);
    expect(rows.map((row) => row.amount)).toEqual([ETHER.toString(), '0']);
    expect(rows[1].requestedAmount).toBe((3n * ETHER).toString());
  });

  it('cannot take more than is unbonding, and leaves released stake alone', async () => {
    const { service } = build();
    await service.requestWithdrawal('v1', (2n * ETHER).toString(), NOW);
    await service.requestWithdrawal('v1', ETHER.toString(), hoursLater(-200));
    await service.releaseDue(NOW);

    expect(await service.slashUnbonding('v1', 10n * ETHER)).toBe(2n * ETHER);
    expect(await service.slashUnbonding('v1', ETHER)).toBe(0n);
    expect(await service.slashUnbonding('v1', 0n)).toBe(0n);
    const position = await service.position('v1');
    expect(position).toMatchObject({ unbonding: '0', released: ETHER.toString() });
  });
});

describe('UnbondingService release timer', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('releases on the configured interval and is off by default', async () => {
    const on = build({ UNBONDING_SWEEP_MS: 1000 });
    const spy = jest.spyOn(on.service, 'releaseDue');
    on.service.onModuleInit();
    await jest.advanceTimersByTimeAsync(2500);
    expect(spy).toHaveBeenCalledTimes(2);
    on.service.onModuleDestroy();

    const off = build();
    const offSpy = jest.spyOn(off.service, 'releaseDue');
    off.service.onModuleInit();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(offSpy).not.toHaveBeenCalled();
  });
});
