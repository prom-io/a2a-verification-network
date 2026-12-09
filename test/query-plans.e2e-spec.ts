import { DataSource, QueryRunner } from 'typeorm';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';

/**
 * The hot per-job and per-verdict queries can be answered from an index.
 *
 * The test tables are tiny, so the planner would rightly prefer a sequential
 * scan; with sequential scans disabled for the session it shows whether an
 * index exists that it can use at all, which is what a missing or unusable
 * index would break. Every check runs in a rolled-back transaction.
 */
describe('Query plans (e2e)', () => {
  let app: INestApplication;
  let runner: QueryRunner;

  const plan = async (sql: string, params: unknown[] = []): Promise<string> => {
    const rows: Array<{ 'QUERY PLAN': string }> = await runner.query(`EXPLAIN ${sql}`, params);
    return rows.map((row) => row['QUERY PLAN']).join('\n');
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    runner = app.get(DataSource).createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await runner.query('SET LOCAL enable_seqscan = off');
  });

  afterAll(async () => {
    await runner?.rollbackTransaction();
    await runner?.release();
    await app?.close();
  });

  it('reads the pending queue from the partial pending index', async () => {
    expect(
      await plan(
        `SELECT * FROM verification_jobs WHERE status = 'pending' ORDER BY "submittedAt" LIMIT 10`,
      ),
    ).toContain('IDX_verification_jobs_pending');
  });

  it('finds expired commit-reveal rounds from the open-rounds index', async () => {
    expect(
      await plan(
        `SELECT * FROM verification_jobs WHERE "verdictMode" = 'commit_reveal' ` +
          `AND status IN ('assigned', 'in_progress') AND "revealDeadline" < now() ORDER BY "revealDeadline"`,
      ),
    ).toContain('IDX_verification_jobs_open_rounds');
  });

  it('finds the jobs of a validator through the GIN index on the committee', async () => {
    expect(
      await plan(`SELECT * FROM verification_jobs WHERE "assignedValidators" @> $1::jsonb`, [
        JSON.stringify(['00000000-0000-4000-8000-000000000001']),
      ]),
    ).toContain('IDX_verification_jobs_committee');
  });

  it('reads the commitments of a round in commit order from one index', async () => {
    expect(
      await plan(`SELECT * FROM verdict_commitments WHERE "jobId" = $1 ORDER BY "committedAt"`, ['job']),
    ).toContain('IDX_verdict_commitments_job_time');
  });

  it('looks verdicts up by job and lists the recent ones from indexes', async () => {
    expect(await plan(`SELECT * FROM verdicts WHERE "jobId" = $1`, ['job'])).toContain('IDX_verdicts_jobId');
    expect(await plan(`SELECT * FROM verdicts ORDER BY "publishedAt" DESC LIMIT 50`)).toContain(
      'IDX_verdicts_publishedAt',
    );
  });

  it('no longer carries the duplicate session index on verdicts', async () => {
    const rows: Array<{ indexname: string }> = await runner.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'verdicts'`,
    );
    const names = rows.map((row) => row.indexname);
    expect(names).not.toContain('IDX_verdicts_sessionId');
    expect(names).toContain('UQ_verdicts_sessionId');
  });
});
