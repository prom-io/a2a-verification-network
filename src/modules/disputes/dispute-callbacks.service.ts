import { Injectable, Logger } from '@nestjs/common';
import { VerdictsService } from '../verdicts/verdicts.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { WebhookDelivery, WebhookEvent } from '../webhooks/entities/webhook-delivery.entity';
import { Dispute } from './entities/dispute.entity';
import { DisputeAppeal } from './entities/dispute-appeal.entity';
import { settlementAction } from './payment-rail-callback';

/**
 * Tells the payment rail how disputes about paid sessions ended, so it can
 * release or claw back escrow without polling. The callback carries the
 * verdict as it stood, the dispute outcome, and the settlement action that
 * follows from it.
 *
 * A callback that cannot be queued is logged: the dispute is decided either
 * way, and the rail can still read the dispute through the API.
 */
@Injectable()
export class DisputeCallbacksService {
  private readonly logger = new Logger(DisputeCallbacksService.name);

  constructor(
    private readonly webhooksService: WebhooksService,
    private readonly verdictsService: VerdictsService,
  ) {}

  async resolved(dispute: Dispute): Promise<WebhookDelivery | null> {
    return this.send(WebhookEvent.DISPUTE_RESOLVED, dispute, {});
  }

  async appealDecided(dispute: Dispute, appeal: DisputeAppeal): Promise<WebhookDelivery | null> {
    return this.send(WebhookEvent.APPEAL_DECIDED, dispute, {
      appealId: appeal.id,
      appealDecision: appeal.decision,
      originalOutcome: appeal.originalOutcome,
    });
  }

  private async send(
    event: WebhookEvent,
    dispute: Dispute,
    extra: Record<string, unknown>,
  ): Promise<WebhookDelivery | null> {
    try {
      const verdict = await this.verdictsService.findOptionalBySessionId(dispute.sessionId);
      return await this.webhooksService.notifyPaymentRail(
        event,
        { sessionId: dispute.sessionId, jobId: verdict?.jobId ?? null },
        {
          disputeId: dispute.id,
          outcome: dispute.outcome,
          settlement: settlementAction(dispute.outcome),
          resolution: dispute.resolution,
          resolvedAt: dispute.resolvedAt,
          verdict: verdict
            ? {
                id: verdict.id,
                outcome: verdict.outcome,
                payableAmount: verdict.payableAmount,
                metaHash: verdict.metaHash,
              }
            : null,
          ...extra,
        },
      );
    } catch (error) {
      this.logger.error(
        `Could not queue the payment rail callback for dispute ${dispute.id}: ${(error as Error).message}`,
      );
      return null;
    }
  }
}
