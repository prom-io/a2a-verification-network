import { ConflictException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { SlashingService } from '../slashing/slashing.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { DisputeCallbacksService } from './dispute-callbacks.service';
import { DisputesService } from './disputes.service';
import { Dispute, DisputeOutcome, DisputeStatus } from './entities/dispute.entity';

function build() {
  const rows: Dispute[] = [];
  const repo = {
    create: jest.fn((data: Partial<Dispute>) => ({ ...data }) as Dispute),
    save: jest.fn(async (dispute: Dispute) => {
      if (!dispute.id) {
        dispute.id = `dispute-${rows.length + 1}`;
        rows.push(dispute);
      }
      return dispute;
    }),
    findOneBy: jest.fn(async ({ id }: { id: string }) => rows.find((row) => row.id === id) ?? null),
  };
  const slashing = { proposeForOverturnedVerdict: jest.fn().mockResolvedValue([]) };
  const callbacks = { resolved: jest.fn().mockResolvedValue(null) };
  const webhooks = {
    listForSession: jest.fn().mockResolvedValue([
      { id: 'delivery-1', payload: { disputeId: 'dispute-1' } },
      { id: 'delivery-2', payload: { disputeId: 'dispute-other' } },
    ]),
  };
  const service = new DisputesService(
    repo as unknown as Repository<Dispute>,
    slashing as unknown as SlashingService,
    callbacks as unknown as DisputeCallbacksService,
    webhooks as unknown as WebhooksService,
  );
  return { service, slashing, callbacks, webhooks };
}

const open = {
  sessionId: 'session-1',
  reason: 'verdict does not match the delivered work',
  initiator: 'did:prom:agent-a',
};

describe('DisputesService payment rail callbacks', () => {
  it('tells the payment rail about every resolution, after slashing', async () => {
    const { service, callbacks, slashing } = build();
    const dispute = await service.open(open);

    const resolved = await service.resolve(dispute.id, {
      resolution: 'the delivery log contradicts the verdict',
      outcome: DisputeOutcome.OVERTURNED,
    });

    expect(callbacks.resolved).toHaveBeenCalledWith(resolved);
    expect(slashing.proposeForOverturnedVerdict.mock.invocationCallOrder[0]).toBeLessThan(
      callbacks.resolved.mock.invocationCallOrder[0],
    );
  });

  it('sends nothing for a resolution that is refused', async () => {
    const { service, callbacks } = build();
    const dispute = await service.open(open);
    await service.resolve(dispute.id, { resolution: 'first' });

    await expect(service.resolve(dispute.id, { resolution: 'second' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(callbacks.resolved).toHaveBeenCalledTimes(1);
  });

  it('lists only the callbacks of the dispute itself', async () => {
    const { service, webhooks } = build();
    const dispute = await service.open(open);

    const callbacks = await service.callbacksFor(dispute.id);

    expect(webhooks.listForSession).toHaveBeenCalledWith('session-1', 'payment_rail');
    expect(callbacks.map((delivery) => delivery.id)).toEqual(['delivery-1']);
  });
});

describe('DisputesService', () => {
  it('opens a dispute in the open state', async () => {
    const { service } = build();

    expect(await service.open(open)).toMatchObject({ ...open, status: DisputeStatus.OPEN });
  });

  it('records the resolution and its outcome', async () => {
    const { service } = build();
    const dispute = await service.open(open);

    const resolved = await service.resolve(dispute.id, {
      resolution: 'verdict upheld after re-verification',
      outcome: DisputeOutcome.UPHELD,
    });

    expect(resolved).toMatchObject({
      status: DisputeStatus.RESOLVED,
      resolution: 'verdict upheld after re-verification',
      outcome: DisputeOutcome.UPHELD,
    });
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
  });

  it('raises slashing proposals when the verdict is overturned', async () => {
    const { service, slashing } = build();
    const dispute = await service.open(open);

    await service.resolve(dispute.id, {
      resolution: 'result hash does not match the artifact',
      outcome: DisputeOutcome.OVERTURNED,
    });

    expect(slashing.proposeForOverturnedVerdict).toHaveBeenCalledTimes(1);
    expect(slashing.proposeForOverturnedVerdict).toHaveBeenCalledWith({
      disputeId: dispute.id,
      sessionId: 'session-1',
      reason: expect.stringContaining('result hash does not match the artifact'),
    });
  });

  it.each([[DisputeOutcome.UPHELD], [undefined]])(
    'does not propose slashing for outcome %s',
    async (outcome) => {
      const { service, slashing } = build();
      const dispute = await service.open(open);

      const resolved = await service.resolve(dispute.id, { resolution: 'closed', outcome });

      expect(resolved.outcome).toBe(outcome ?? null);
      expect(slashing.proposeForOverturnedVerdict).not.toHaveBeenCalled();
    },
  );

  it('refuses to resolve a dispute twice', async () => {
    const { service, slashing } = build();
    const dispute = await service.open(open);
    await service.resolve(dispute.id, { resolution: 'first' });

    await expect(
      service.resolve(dispute.id, { resolution: 'second', outcome: DisputeOutcome.OVERTURNED }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(slashing.proposeForOverturnedVerdict).not.toHaveBeenCalled();
  });

  it('reports an unknown dispute as not found', async () => {
    const { service } = build();

    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});
