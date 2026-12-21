import { ServiceUnavailableException } from '@nestjs/common';
import { JobStatus } from '../jobs/entities/verification-job.entity';
import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import { at, buildRound } from './testing/round.fixture';

describe('CommitRevealService during an emergency pause', () => {
  it('keeps the reveals but does not settle until the pause is lifted', async () => {
    const { validators, commit, reveal, service, verdicts, job, pause } = buildRound(2);
    const [a, b] = validators;
    await commit(a, VerdictOutcome.ACCEPT);
    await commit(b, VerdictOutcome.ACCEPT);
    pause.paused = true;

    await reveal(a, VerdictOutcome.ACCEPT);
    const round = await reveal(b, VerdictOutcome.ACCEPT);

    expect(round.phase).toBe('reveal');
    expect(round.commitments.every((c) => c.revealed)).toBe(true);
    expect(verdicts.createAndPublish).not.toHaveBeenCalled();
    await expect(service.finalize(job.id, at(30))).rejects.toBeInstanceOf(ServiceUnavailableException);

    pause.paused = false;
    const settled = await service.finalize(job.id, at(30));

    expect(settled.phase).toBe('finalized');
    expect(job.status).toBe(JobStatus.COMPLETED);
    expect(verdicts.createAndPublish).toHaveBeenCalledTimes(1);
  });

  it('still accepts commitments while paused', async () => {
    const { validators, commit, pause } = buildRound(2);
    pause.paused = true;

    await expect(commit(validators[0], VerdictOutcome.REJECT)).resolves.toMatchObject({ revealed: false });
  });
});
