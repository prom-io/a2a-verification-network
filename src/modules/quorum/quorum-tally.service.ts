import { Injectable } from '@nestjs/common';
import { VerificationJob } from '../jobs/entities/verification-job.entity';
import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import {
  DEFAULT_THRESHOLD_BPS,
  QuorumRules,
  QuorumWeighting,
  RevealedVote,
  RoundTally,
  tallyRound,
} from './quorum-tally';

/** What the tally needs from a job: its committee and the rules fixed at assignment. */
export type TallyableJob = Pick<
  VerificationJob,
  'assignedValidators' | 'quorumWeighting' | 'quorumThresholdBps' | 'committeeWeights'
>;

/** A vote as stored by a voting scheme; only revealed votes count. */
export interface CastVote {
  validatorId: string;
  outcome: VerdictOutcome | null;
  revealedAt?: Date | null;
}

/**
 * Domain service for deciding a committee round. Stateless and free of I/O:
 * it turns a job's committee, its recorded rules and the votes cast into a
 * tally, so the voting scheme (today commit-reveal) only has to collect votes.
 */
@Injectable()
export class QuorumTallyService {
  /** The rules fixed on the job at assignment; older jobs vote one-per-validator. */
  rulesOf(job: TallyableJob): QuorumRules {
    return {
      weighting: job.quorumWeighting ?? QuorumWeighting.EQUAL,
      thresholdBps: job.quorumThresholdBps ?? DEFAULT_THRESHOLD_BPS,
      weights: job.committeeWeights ?? {},
    };
  }

  /** Tallies the revealed votes among `votes`; unrevealed ones are ignored. */
  tally(job: TallyableJob, votes: CastVote[]): RoundTally {
    const revealed: RevealedVote[] = votes
      .filter((vote) => (vote.revealedAt === undefined || vote.revealedAt) && vote.outcome)
      .map((vote) => ({ validatorId: vote.validatorId, outcome: vote.outcome as VerdictOutcome }));
    return tallyRound(revealed, job.assignedValidators, this.rulesOf(job));
  }

  /** Validators that revealed an outcome other than the decided one. */
  dissenters(votes: CastVote[], tally: RoundTally): string[] {
    if (!tally.outcome) return [];
    return votes
      .filter((vote) => vote.revealedAt && vote.outcome && vote.outcome !== tally.outcome)
      .map((vote) => vote.validatorId);
  }
}
