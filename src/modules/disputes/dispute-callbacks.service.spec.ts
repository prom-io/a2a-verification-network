import { VerdictsService } from '../verdicts/verdicts.service';
import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import { WebhooksService } from '../webhooks/webhooks.service';
import { WebhookEvent } from '../webhooks/entities/webhook-delivery.entity';
import { AppealDecision } from './appeal-quorum';
import { DisputeCallbacksService } from './dispute-callbacks.service';
import { DisputeAppeal } from './entities/dispute-appeal.entity';
import { Dispute, DisputeOutcome, DisputeStatus } from './entities/dispute.entity';
import { settlementAction } from './payment-rail-callback';

const RESOLVED_AT = new Date('2026-03-01T12:00:00.000Z');
const dispute = {
  id: 'dispute-1',
  sessionId: 'session-1',
  status: DisputeStatus.RESOLVED,
  outcome: DisputeOutcome.OVERTURNED,
  resolution: 'the delivery log contradicts the verdict',
  resolvedAt: RESOLVED_AT,
} as Dispute;

function build(verdict: Record<string, unknown> | null = {
  id: 'verdict-1',
  jobId: 'job-1',
  outcome: VerdictOutcome.ACCEPT,
  payableAmount: '1.5',
  metaHash: '0xmeta',
}) {
  const webhooks = { notifyPaymentRail: jest.fn(async () => ({ id: 'delivery-1' })) };
  const verdicts = { findOptionalBySessionId: jest.fn(async () => verdict) };
  const service = new DisputeCallbacksService(
    webhooks as unknown as WebhooksService,
    verdicts as unknown as VerdictsService,
  );
  return { service, webhooks, verdicts };
}

describe('settlementAction', () => {
  it('maps the dispute outcome to what the payment rail should do', () => {
    expect(settlementAction(DisputeOutcome.UPHELD)).toBe('apply_verdict');
    expect(settlementAction(DisputeOutcome.OVERTURNED)).toBe('reverse_verdict');
    expect(settlementAction(null)).toBe('none');
    expect(settlementAction(undefined)).toBe('none');
  });
});

describe('DisputeCallbacksService', () => {
  it('sends the resolution with the verdict and the settlement action', async () => {
    const { service, webhooks } = build();

    await service.resolved(dispute);

    expect(webhooks.notifyPaymentRail).toHaveBeenCalledWith(
      WebhookEvent.DISPUTE_RESOLVED,
      { sessionId: 'session-1', jobId: 'job-1' },
      {
        disputeId: 'dispute-1',
        outcome: DisputeOutcome.OVERTURNED,
        settlement: 'reverse_verdict',
        resolution: 'the delivery log contradicts the verdict',
        resolvedAt: RESOLVED_AT,
        verdict: { id: 'verdict-1', outcome: 'accept', payableAmount: '1.5', metaHash: '0xmeta' },
      },
    );
  });

  it('sends the appeal decision with the outcome that now applies', async () => {
    const { service, webhooks } = build();
    const appeal = {
      id: 'appeal-1',
      decision: AppealDecision.REVERSED,
      originalOutcome: DisputeOutcome.OVERTURNED,
    } as DisputeAppeal;

    await service.appealDecided({ ...dispute, outcome: DisputeOutcome.UPHELD } as Dispute, appeal);

    expect(webhooks.notifyPaymentRail).toHaveBeenCalledWith(
      WebhookEvent.APPEAL_DECIDED,
      { sessionId: 'session-1', jobId: 'job-1' },
      expect.objectContaining({
        settlement: 'apply_verdict',
        appealId: 'appeal-1',
        appealDecision: AppealDecision.REVERSED,
        originalOutcome: DisputeOutcome.OVERTURNED,
      }),
    );
  });

  it('still reports a dispute about a session without a verdict', async () => {
    const { service, webhooks } = build(null);

    await service.resolved({ ...dispute, outcome: null } as Dispute);

    expect(webhooks.notifyPaymentRail).toHaveBeenCalledWith(
      WebhookEvent.DISPUTE_RESOLVED,
      { sessionId: 'session-1', jobId: null },
      expect.objectContaining({ settlement: 'none', verdict: null }),
    );
  });

  it('never fails the dispute because the callback could not be queued', async () => {
    const { service, webhooks } = build();
    webhooks.notifyPaymentRail.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.resolved(dispute)).resolves.toBeNull();
  });
});
