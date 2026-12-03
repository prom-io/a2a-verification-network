import { DisputeOutcome } from './entities/dispute.entity';

/**
 * What the payment rail should do with the escrow of a disputed session:
 *  - apply_verdict: the verdict stands; settle as it says;
 *  - reverse_verdict: the verdict was wrong; the rail must not settle on it
 *    (refund or hold, by its own rules);
 *  - none: the resolution says nothing about the verdict.
 */
export type SettlementAction = 'apply_verdict' | 'reverse_verdict' | 'none';

export function settlementAction(outcome: DisputeOutcome | null | undefined): SettlementAction {
  if (outcome === DisputeOutcome.UPHELD) return 'apply_verdict';
  if (outcome === DisputeOutcome.OVERTURNED) return 'reverse_verdict';
  return 'none';
}
