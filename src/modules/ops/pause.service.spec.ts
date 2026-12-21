import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { SystemFlag } from './entities/system-flag.entity';
import { PauseScope, PauseService, parseForcedScopes } from './pause.service';

function build(settings: Record<string, unknown> = {}, rows: SystemFlag[] = []) {
  const repo = {
    create: jest.fn((data: Partial<SystemFlag>) => ({ ...data }) as SystemFlag),
    save: jest.fn(async (flag: SystemFlag) => {
      const index = rows.findIndex((row) => row.key === flag.key);
      if (index >= 0) rows[index] = flag;
      else rows.push(flag);
      return flag;
    }),
    find: jest.fn(async () => rows),
  };
  const config = { get: jest.fn((key: string, fallback?: unknown) => settings[key] ?? fallback) };
  const service = new PauseService(repo as unknown as Repository<SystemFlag>, config as unknown as ConfigService);
  return { service, repo, rows };
}

describe('PauseService', () => {
  afterEach(() => jest.useRealTimers());

  it('is open until an operator pauses a scope', async () => {
    const { service } = build();
    await service.onModuleInit();

    expect(service.isPaused(PauseScope.JOB_INTAKE)).toBe(false);
    expect(() => service.assertNotPaused(PauseScope.VERDICT_POSTING)).not.toThrow();
    service.onModuleDestroy();
  });

  it('pauses only the scopes asked for, with the reason in the 503', async () => {
    const { service, rows } = build();

    await service.pause([PauseScope.VERDICT_POSTING], 'signer key suspected leaked', 'did:prom:op-1');

    expect(service.isPaused(PauseScope.VERDICT_POSTING)).toBe(true);
    expect(service.isPaused(PauseScope.JOB_INTAKE)).toBe(false);
    expect(() => service.assertNotPaused(PauseScope.VERDICT_POSTING)).toThrow(ServiceUnavailableException);
    expect(() => service.assertNotPaused(PauseScope.VERDICT_POSTING)).toThrow(
      'verdict_posting is paused by the operator: signer key suspected leaked',
    );
    expect(rows).toEqual([
      expect.objectContaining({ key: 'pause:verdict_posting', updatedBy: 'did:prom:op-1' }),
    ]);
    expect(service.status().verdict_posting).toMatchObject({
      paused: true,
      source: 'api',
      pausedBy: 'did:prom:op-1',
    });
  });

  it('resumes, and another instance follows on its next refresh', async () => {
    const shared: SystemFlag[] = [];
    const first = build({}, shared);
    const second = build({}, shared);
    await second.service.refresh();

    await first.service.pause([PauseScope.JOB_INTAKE], 'incident 42', 'op');
    expect(second.service.isPaused(PauseScope.JOB_INTAKE)).toBe(false);
    await second.service.refresh();
    expect(second.service.isPaused(PauseScope.JOB_INTAKE)).toBe(true);

    await first.service.resume([PauseScope.JOB_INTAKE], 'op');
    await second.service.refresh();
    expect(second.service.isPaused(PauseScope.JOB_INTAKE)).toBe(false);
    expect(first.service.status().job_intake).toEqual({
      paused: false,
      source: null,
      reason: null,
      pausedBy: null,
      pausedAt: null,
    });
  });

  it('keeps the last known state when the database cannot be read', async () => {
    const { service, repo } = build();
    await service.pause([PauseScope.VERDICT_POSTING], 'incident', 'op');
    repo.find.mockRejectedValueOnce(new Error('connection lost'));

    await service.refresh();

    expect(service.isPaused(PauseScope.VERDICT_POSTING)).toBe(true);
  });

  it('pauses from the environment, and that pause cannot be lifted through the API', async () => {
    const { service } = build({ EMERGENCY_PAUSE: 'all' });
    await service.onModuleInit();

    expect(service.isPaused(PauseScope.JOB_INTAKE)).toBe(true);
    expect(service.status().verdict_posting).toMatchObject({ paused: true, source: 'env' });
    await expect(service.resume([PauseScope.VERDICT_POSTING], 'op')).rejects.toBeInstanceOf(ConflictException);
    service.onModuleDestroy();
  });

  it('re-reads the switch on the configured interval', async () => {
    jest.useFakeTimers();
    const { service, repo } = build({ PAUSE_REFRESH_MS: 1000 });
    await service.onModuleInit();
    repo.find.mockClear();

    await jest.advanceTimersByTimeAsync(3000);
    expect(repo.find).toHaveBeenCalledTimes(3);

    service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(3000);
    expect(repo.find).toHaveBeenCalledTimes(3);
  });
});

describe('parseForcedScopes', () => {
  it('reads all, a list of scopes, or nothing', () => {
    expect([...parseForcedScopes('')]).toEqual([]);
    expect([...parseForcedScopes('ALL')].sort()).toEqual(['job_intake', 'verdict_posting']);
    expect([...parseForcedScopes(' verdict_posting ,')]).toEqual(['verdict_posting']);
  });

  it('refuses a typo rather than reading it as not paused', () => {
    expect(() => parseForcedScopes('verdicts')).toThrow('EMERGENCY_PAUSE: "verdicts" is not one of');
  });
});
