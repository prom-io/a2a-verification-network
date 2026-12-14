import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { ethers } from 'ethers';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { EntityType } from '../src/modules/reputation/entities/reputation-score.entity';
import { ReputationService } from '../src/modules/reputation/reputation.service';
import { CsrfSession, csrfSession, mutate } from './helpers/csrf';

const ETHER = 10n ** 18n;

interface Position {
  bonded: string;
  unbonding: string;
  released: string;
  withdrawals: Array<{ id: string; status: string; amount: string; requestedAmount: string }>;
}

/**
 * Reputation-gated committees and stake unbonding against the real schema.
 *
 * Four validators: two veterans with a perfect record, a newcomer nobody has
 * rated, and an offender with a record of wrong verdicts. Policies with a
 * reputation minimum decide who may be drawn; withdrawals go through the
 * unbonding queue, which slashing can still reach. The unbonding period is
 * zero for this suite so the release can be observed.
 */
describe('Reputation gating and unbonding (e2e)', () => {
  let app: INestApplication;
  let csrf: CsrfSession;
  const ids: Record<'veteran1' | 'veteran2' | 'newcomer' | 'offender', string> = {
    veteran1: '',
    veteran2: '',
    newcomer: '',
    offender: '',
  };
  const saved = process.env.UNBONDING_PERIOD_HOURS;

  const register = async (label: string, stake: bigint) => {
    const wallet = ethers.Wallet.createRandom();
    const res = await mutate(app, csrf, 'post', '/validators')
      .send({
        address: wallet.address,
        publicKey: wallet.signingKey.compressedPublicKey,
        stake: stake.toString(),
        endpoint: `http://${label}:9090`,
      })
      .expect(201);
    return res.body.id as string;
  };

  const createPolicy = async (minReputationScore: number) =>
    (
      await mutate(app, csrf, 'post', '/policies')
        .send({
          name: `gated-${minReputationScore}-${randomUUID().slice(0, 8)}`,
          verificationClass: 'class_1',
          selectionRule: {},
          verificationMethod: 'llm-judge',
          quorumThreshold: 2,
          price: '0',
          minReputationScore,
        })
        .expect(201)
    ).body as { id: string; version: number };

  const submit = (policyId: string, extra: Record<string, unknown> = {}) => {
    const sessionId = randomUUID();
    return mutate(app, csrf, 'post', '/jobs')
      .send({ sessionId, requestHash: ethers.id(`request-${sessionId}`), policyId, ...extra })
      .expect(201);
  };

  /** The committee as assigned; the submit response shows the job before assignment. */
  const committeeOf = async (jobId: string): Promise<string[]> =>
    (await request(app.getHttpServer()).get(`/jobs/${jobId}`).expect(200)).body.assignedValidators;

  const position = async (validatorId: string): Promise<Position> =>
    (await request(app.getHttpServer()).get(`/validators/${validatorId}/withdrawals`).expect(200)).body;

  beforeAll(async () => {
    process.env.UNBONDING_PERIOD_HOURS = '0';
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    csrf = await csrfSession(app);

    // Committees are drawn from every staked validator in the database; retire
    // the ones other suites left behind so only this suite's four can be drawn.
    const existing = await request(app.getHttpServer()).get('/validators').expect(200);
    for (const validator of existing.body as Array<{ id: string; isActive: boolean }>) {
      if (validator.isActive) await mutate(app, csrf, 'delete', `/validators/${validator.id}`).expect(200);
    }

    ids.veteran1 = await register('veteran-1', 10n * ETHER);
    ids.veteran2 = await register('veteran-2', 10n * ETHER);
    ids.newcomer = await register('newcomer', 10n * ETHER);
    ids.offender = await register('offender', 10n * ETHER);

    // Reputation is earned through verdicts; recording observations directly
    // stands in for a history of jobs.
    const reputation = app.get(ReputationService);
    // Veterans: three good verdicts and one bad (score 0.875). Offender: six
    // lost disputes (score 0.3), low enough to stay under the neutral score
    // even after a good verdict or two in this suite.
    for (const id of [ids.veteran1, ids.veteran2]) {
      for (const accurate of [true, true, true, false]) {
        await reputation.recordObservation(id, EntityType.VALIDATOR, { accurate });
      }
    }
    for (let i = 0; i < 6; i++) {
      await reputation.recordObservation(ids.offender, EntityType.VALIDATOR, {
        accurate: false,
        disputeLost: true,
      });
    }
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.UNBONDING_PERIOD_HOURS;
    else process.env.UNBONDING_PERIOD_HOURS = saved;
    await app?.close();
  });

  describe('reputation gating', () => {
    it('shows which validators a policy admits', async () => {
      const policy = await createPolicy(0.8);

      const report = await request(app.getHttpServer())
        .get(`/policies/${policy.id}/eligible-validators`)
        .expect(200);

      const admitted = Object.fromEntries(
        report.body.validators.map((v: { id: string; qualifies: boolean }) => [v.id, v.qualifies]),
      );
      expect(report.body).toMatchObject({ minReputationScore: 0.8, qualifying: 2 });
      expect(admitted).toEqual({
        [ids.veteran1]: true,
        [ids.veteran2]: true,
        [ids.newcomer]: false,
        [ids.offender]: false,
      });
      const newcomer = report.body.validators.find((v: { id: string }) => v.id === ids.newcomer);
      expect(newcomer.score).toBe(0.5);
    });

    it('draws the committee of a gated job only from qualifying validators', async () => {
      const policy = await createPolicy(0.8);

      for (let i = 0; i < 5; i++) {
        const res = await submit(policy.id);
        expect(res.body.verification.outcome).toBe('accept');
        expect([...(await committeeOf(res.body.job.id))].sort()).toEqual([ids.veteran1, ids.veteran2].sort());
      }
    });

    it('fails a job nobody is good enough for instead of issuing a verdict', async () => {
      const policy = await createPolicy(0.99);

      const res = await submit(policy.id);

      expect(res.body.verification).toMatchObject({ outcome: 'failed', verdictId: null });
      const job = await request(app.getHttpServer()).get(`/jobs/${res.body.job.id}`).expect(200);
      expect(job.body.status).toBe('failed');
      await request(app.getHttpServer()).get(`/verdicts/${res.body.job.sessionId}`).expect(404);
    });

    it('keeps applying the version a queued job was pinned to after the policy changes', async () => {
      const policy = await createPolicy(0.99);
      const queued = await submit(policy.id, { deferred: true });
      expect(queued.body.job).toMatchObject({ policyVersion: 1 });
      expect(queued.body.job.policyHash).toMatch(/^0x[0-9a-f]{64}$/);

      const relaxed = await mutate(app, csrf, 'put', `/policies/${policy.id}`)
        .send({ minReputationScore: 0 })
        .expect(200);
      expect(relaxed.body.version).toBe(2);

      // Queued before the change: still verified under version 1, which
      // nobody meets, although version 2 would admit everyone.
      await mutate(app, csrf, 'post', '/jobs/queue/drain').send({ limit: 100 }).expect(200);
      const job = await request(app.getHttpServer()).get(`/jobs/${queued.body.job.id}`).expect(200);
      expect(job.body.status).toBe('failed');

      // Submitted after it: the relaxed rules apply.
      const fresh = await submit(policy.id);
      expect(fresh.body.job.policyVersion).toBe(2);
      expect(fresh.body.verification.outcome).toBe('accept');

      const versions = await request(app.getHttpServer()).get(`/policies/${policy.id}/versions`).expect(200);
      expect(versions.body.map((v: { version: number }) => v.version)).toEqual([1, 2]);
      expect(versions.body[0].contentHash).toBe(queued.body.job.policyHash);
    });

    it('lets newcomers in under a policy at the neutral score, but not the offender', async () => {
      const policy = await createPolicy(0.5);

      const res = await submit(policy.id);

      const committee = await committeeOf(res.body.job.id);
      expect(committee).not.toContain(ids.offender);
      expect([...committee].sort()).toEqual([ids.veteran1, ids.veteran2, ids.newcomer].sort());
    });

    it('refuses to pin a version the policy does not have', async () => {
      const policy = await createPolicy(0);
      const sessionId = randomUUID();

      await mutate(app, csrf, 'post', '/jobs')
        .send({
          sessionId,
          requestHash: ethers.id(`request-${sessionId}`),
          policyId: policy.id,
          policyVersion: 9,
        })
        .expect(400);
    });
  });

  describe('unbonding', () => {
    it('moves a partial withdrawal out of the bonded stake and lets it be cancelled', async () => {
      const id = ids.newcomer;

      const queued = await mutate(app, csrf, 'post', `/validators/${id}/withdrawals`)
        .send({ amount: (4n * ETHER).toString() })
        .expect(201);
      expect(queued.body).toMatchObject({ status: 'unbonding', amount: (4n * ETHER).toString() });
      expect(await position(id)).toMatchObject({
        bonded: (6n * ETHER).toString(),
        unbonding: (4n * ETHER).toString(),
      });

      // 6 ether bonded: leaving 0.5 behind is neither staying nor leaving.
      await mutate(app, csrf, 'post', `/validators/${id}/withdrawals`)
        .send({ amount: (11n * ETHER / 2n).toString() })
        .expect(409);
      await mutate(app, csrf, 'post', `/validators/${id}/withdrawals`)
        .send({ amount: (7n * ETHER).toString() })
        .expect(409);
      await mutate(app, csrf, 'post', `/validators/${id}/withdrawals`).send({ amount: '0' }).expect(400);

      await mutate(app, csrf, 'delete', `/validators/${id}/withdrawals/${queued.body.id}`).expect(200);
      expect(await position(id)).toMatchObject({ bonded: (10n * ETHER).toString(), unbonding: '0' });
      await mutate(app, csrf, 'delete', `/validators/${id}/withdrawals/${queued.body.id}`).expect(409);
    });

    it('takes withdrawn stake out of committee weight at once', async () => {
      const id = ids.newcomer;
      await mutate(app, csrf, 'post', `/validators/${id}/withdrawals`)
        .send({ amount: (5n * ETHER).toString() })
        .expect(201);

      const set = await request(app.getHttpServer()).get('/validators/set').expect(200);
      const entry = set.body.validators.find((v: { id: string }) => v.id === id);
      expect(entry).toMatchObject({ tier: 'silver', stake: (5n * ETHER).toString() });
    });

    it('can still slash stake that is unbonding', async () => {
      const policy = await createPolicy(0.8);
      const res = await submit(policy.id);
      const sessionId: string = res.body.job.sessionId;
      const signer = (await committeeOf(res.body.job.id)).find((id) => id === ids.veteran1) as string;
      expect(signer).toBeDefined();

      const dispute = await mutate(app, csrf, 'post', '/disputes')
        .send({ sessionId, reason: 'nothing was delivered', initiator: 'did:prom:agent-a' })
        .expect(201);
      await mutate(app, csrf, 'patch', `/disputes/${dispute.body.id}/resolve`)
        .send({ resolution: 'the verdict was wrong', outcome: 'overturned' })
        .expect(200);
      const proposals = await request(app.getHttpServer())
        .get('/slashing/proposals')
        .query({ disputeId: dispute.body.id, validatorId: signer })
        .expect(200);
      expect(proposals.body).toHaveLength(1);

      // The signer leaves before the slash is approved.
      await mutate(app, csrf, 'delete', `/validators/${signer}`).expect(200);
      expect(await position(signer)).toMatchObject({ bonded: '0', unbonding: (10n * ETHER).toString() });

      const approved = await mutate(app, csrf, 'patch', `/slashing/proposals/${proposals.body[0].id}/approve`)
        .send({ decidedBy: 'did:prom:operator-1' })
        .expect(200);

      expect(approved.body.amount).toBe(ETHER.toString());
      const after = await position(signer);
      expect(after).toMatchObject({ bonded: '0', unbonding: (9n * ETHER).toString() });
      expect(after.withdrawals[0].requestedAmount).toBe((10n * ETHER).toString());
    });

    it('releases withdrawals once the unbonding period is over', async () => {
      const released = await mutate(app, csrf, 'post', '/validators/withdrawals/release').expect(200);

      expect(released.body.released.length).toBeGreaterThan(0);
      for (const withdrawal of released.body.released) expect(withdrawal.status).toBe('released');
      expect((await position(ids.newcomer)).released).toBe((5n * ETHER).toString());
      // A released withdrawal cannot be cancelled any more.
      const { withdrawals } = await position(ids.newcomer);
      const done = withdrawals.find((w) => w.status === 'released') as { id: string };
      await mutate(app, csrf, 'delete', `/validators/${ids.newcomer}/withdrawals/${done.id}`).expect(409);
    });
  });
});
