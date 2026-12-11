import { ethers } from 'ethers';
import { VerdictOutcome } from '../verdicts/entities/verdict.entity';

/**
 * Hash a validator publishes in the commit phase.
 *
 * Job and validator are part of the preimage so a commitment cannot be replayed
 * for another job or copied by another validator; the 32-byte salt keeps the
 * three possible outcomes from being brute-forced out of the hash.
 */
export function computeCommitHash(
  jobId: string,
  validatorId: string,
  outcome: VerdictOutcome,
  salt: string,
): string {
  return ethers.solidityPackedKeccak256(
    ['string', 'string', 'string', 'bytes32'],
    [jobId, validatorId, outcome, salt],
  );
}

/** Address that signed the commitment hash (EIP-191 personal message). */
export function recoverCommitSigner(commitHash: string, signature: string): string {
  return ethers.verifyMessage(ethers.getBytes(commitHash), signature);
}
