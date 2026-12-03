import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { ethers } from 'ethers';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { verifyWebhookRequest } from '../src/modules/webhooks/webhook-signature';
import { CsrfSession, csrfSession, mutate } from './helpers/csrf';
import { WebhookReceiver, eventually } from './helpers/webhook-receiver';

const RAIL_SECRET = 'rail-e2e-secret-0123456789abcdef0123';

/**
 * Dispute outcomes pushed to the payment rail: a receiver on the loopback
 * interface plays the rail and checks every callback with the rail secret.
 */
describe('Payment rail dispute callbacks (e2e)', () => {
  let app: INestApplication;
  let csrf: CsrfSession;
  const rail = new WebhookReceiver();
  const saved: Record<string, string | undefined> = {};

  const disputedSession = async () => {
    const sessionId = randomUUID();
    await mutate(app, csrf, 'post', '/jobs')
      .send({ sessionId, requestHash: ethers.id(`request-${sessionId}`), policyId: randomUUID() })
      .expect(201);
    const verdict = await request(app.getHttpServer()).get(`/verdicts/${sessionId}`).expect(200);
    const dispute = await mutate(app, csrf, 'post', '/disputes')
      .send({ sessionId, reason: 'the result was never delivered', initiator: 'did:prom:agent-a' })
      .expect(201);
    return { sessionId, verdict: verdict.body, disputeId: dispute.body.id as string };
  };

  const callbacksOf = (disputeId: string) =>
    eventually(async () => {
      const res = await request(app.getHttpServer()).get(`/disputes/${disputeId}/callbacks`).expect(200);
      const done = (res.body as Array<{ status: string }>).filter((d) => d.status !== 'pending');
      return done.length > 0 ? res.body : undefined;
    }, `callbacks of dispute ${disputeId}`);

  beforeAll(async () => {
    await rail.start();
    const settings = {
      PAYMENT_RAIL_CALLBACK_URL: `${rail.url}/verification/callbacks`,
      PAYMENT_RAIL_CALLBACK_SECRET: RAIL_SECRET,
    };
    for (const [key, value] of Object.entries(settings)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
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
    await app?.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rail.stop();
  });

  it('pushes a signed resolution with the settlement action to the rail', async () => {
    const { sessionId, verdict, disputeId } = await disputedSession();

    await mutate(app, csrf, 'patch', `/disputes/${disputeId}/resolve`)
      .send({ resolution: 'the delivery log shows nothing was delivered', outcome: 'overturned' })
      .expect(200);

    const [delivery] = await callbacksOf(disputeId);
    expect(delivery).toMatchObject({
      channel: 'payment_rail',
      event: 'dispute.resolved',
      status: 'delivered',
      sessionId,
      jobId: verdict.jobId,
    });

    const call = rail.received.find((r) => JSON.parse(r.body).disputeId === disputeId);
    expect(call?.path).toBe('/verification/callbacks');
    expect(
      verifyWebhookRequest({
        secrets: RAIL_SECRET,
        signature: call?.headers['x-prom-signature'] as string,
        timestamp: call?.headers['x-prom-timestamp'] as string,
        body: call?.body ?? '',
      }),
    ).toEqual({ valid: true });
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      event: 'dispute.resolved',
      disputeId,
      sessionId,
      outcome: 'overturned',
      settlement: 'reverse_verdict',
      verdict: { id: verdict.id, outcome: verdict.outcome },
    });
  });

  it('tells the rail to apply the verdict when it is upheld', async () => {
    const { disputeId } = await disputedSession();

    await mutate(app, csrf, 'patch', `/disputes/${disputeId}/resolve`)
      .send({ resolution: 'delivered as agreed', outcome: 'upheld' })
      .expect(200);

    const [delivery] = await callbacksOf(disputeId);
    expect(delivery.payload).toMatchObject({ outcome: 'upheld', settlement: 'apply_verdict' });
  });

  it('keeps a callback the rail refused for retry without failing the dispute', async () => {
    rail.answer('/verification/callbacks', 503);
    try {
      const { disputeId } = await disputedSession();

      const resolved = await mutate(app, csrf, 'patch', `/disputes/${disputeId}/resolve`)
        .send({ resolution: 'no outcome stated' })
        .expect(200);
      expect(resolved.body.status).toBe('resolved');

      const deliveries = await eventually(async () => {
        const res = await request(app.getHttpServer()).get(`/disputes/${disputeId}/callbacks`).expect(200);
        return res.body[0]?.attempts > 0 ? res.body : undefined;
      }, 'first attempt');
      expect(deliveries[0]).toMatchObject({ status: 'pending', lastStatusCode: 503 });
      expect(deliveries[0].payload.settlement).toBe('none');
    } finally {
      rail.answer('/verification/callbacks', 204);
    }
  });

  it('lists nothing for a dispute that is still open, and 404 for an unknown one', async () => {
    const { disputeId } = await disputedSession();

    expect((await request(app.getHttpServer()).get(`/disputes/${disputeId}/callbacks`).expect(200)).body).toEqual(
      [],
    );
    await request(app.getHttpServer()).get(`/disputes/${randomUUID()}/callbacks`).expect(404);
  });
});
