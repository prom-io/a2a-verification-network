import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { ethers } from 'ethers';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CsrfSession, csrfSession, mutate } from './helpers/csrf';

/**
 * Emergency pause end to end: the switch is stored in system_flags, stops job
 * intake or verdict posting, and lets the queue catch up once lifted.
 */
describe('Emergency pause (e2e)', () => {
  let app: INestApplication;
  let csrf: CsrfSession;
  const operator = 'did:prom:operator-on-call';

  const submit = () => {
    const sessionId = randomUUID();
    return mutate(app, csrf, 'post', '/jobs').send({
      sessionId,
      requestHash: ethers.id(`request-${sessionId}`),
      policyId: randomUUID(),
    });
  };
  const pause = (scope: string, reason = 'incident drill') =>
    mutate(app, csrf, 'post', '/ops/pause').send({ scope, reason, actor: operator });
  const resume = (scope: string) => mutate(app, csrf, 'post', '/ops/resume').send({ scope, actor: operator });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    csrf = await csrfSession(app);
  });

  afterAll(async () => {
    // Never leave the shared database paused for the suites after this one.
    if (app) await resume('all');
    await app?.close();
  });

  it('starts unpaused and reports the pause on the health endpoint', async () => {
    const state = await request(app.getHttpServer()).get('/ops/pause').expect(200);
    expect(state.body).toEqual({
      job_intake: expect.objectContaining({ paused: false }),
      verdict_posting: expect.objectContaining({ paused: false }),
    });
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.pause.job_intake.paused).toBe(false);
  });

  it('refuses new jobs while intake is paused', async () => {
    const paused = await pause('job_intake', 'committee draw under investigation').expect(200);
    expect(paused.body.job_intake).toMatchObject({ paused: true, source: 'api', pausedBy: operator });

    const refused = await submit().expect(503);
    expect(refused.body.message).toContain('committee draw under investigation');

    await resume('job_intake').expect(200);
    await submit().expect(201);
  });

  it('queues jobs instead of issuing verdicts while posting is paused, then catches up', async () => {
    await pause('verdict_posting').expect(200);

    const queued = await submit().expect(201);
    expect(queued.body).toMatchObject({ queued: true, verification: null });
    const drained = await mutate(app, csrf, 'post', '/jobs/queue/drain').send({ limit: 100 }).expect(200);
    expect(drained.body).toEqual([]);
    await request(app.getHttpServer()).get(`/verdicts/${queued.body.job.sessionId}`).expect(404);

    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.pause.verdict_posting).toMatchObject({ paused: true, reason: 'incident drill' });

    await resume('verdict_posting').expect(200);
    const after = await mutate(app, csrf, 'post', '/jobs/queue/drain').send({ limit: 100 }).expect(200);
    expect(after.body.map((result: { jobId: string }) => result.jobId)).toContain(queued.body.job.id);
    await request(app.getHttpServer()).get(`/verdicts/${queued.body.job.sessionId}`).expect(200);
  });

  it('pauses and resumes everything at once', async () => {
    const paused = await pause('all').expect(200);
    expect(paused.body.job_intake.paused && paused.body.verdict_posting.paused).toBe(true);

    const resumed = await resume('all').expect(200);
    expect(resumed.body.job_intake.paused || resumed.body.verdict_posting.paused).toBe(false);
  });

  it('validates pause requests', async () => {
    await mutate(app, csrf, 'post', '/ops/pause').send({ scope: 'payouts', reason: 'x'.repeat(10), actor: operator }).expect(400);
    await mutate(app, csrf, 'post', '/ops/pause').send({ scope: 'all', reason: 'no', actor: operator }).expect(400);
    await mutate(app, csrf, 'post', '/ops/pause').send({ scope: 'all', reason: 'no actor given' }).expect(400);
  });
});
