import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { VerificationClass, VerificationPolicy } from './entities/verification-policy.entity';
import { PolicyVersion } from './entities/policy-version.entity';
import { PoliciesService } from './policies.service';
import { hashSnapshot, snapshotOf } from './policy-snapshot';

const ID = '0e3a2f1c-6b7d-4c8e-9f10-2a3b4c5d6e7f';
const OTHER = 'a7e0d6c4-1111-4222-8333-444455556666';

function build(seed: Partial<VerificationPolicy>[] = []) {
  const policies: VerificationPolicy[] = seed.map((row) => ({ ...row }) as VerificationPolicy);
  const versions: PolicyVersion[] = [];
  const matches = <T>(row: T, where: Partial<T>) =>
    Object.entries(where).every(([key, value]) => row[key as keyof T] === value);

  const policyRepo = {
    create: jest.fn((data: Partial<VerificationPolicy>) => ({ ...data }) as VerificationPolicy),
    save: jest.fn(async (policy: VerificationPolicy) => {
      policy.id = policy.id ?? ID;
      if (!policies.includes(policy)) policies.push(policy);
      return policy;
    }),
    find: jest.fn(async () => policies),
    findOne: jest.fn(async ({ where }: { where: Partial<VerificationPolicy> }) =>
      policies.find((row) => matches(row, where)) ?? null,
    ),
    findOneBy: jest.fn(async (where: Partial<VerificationPolicy>) =>
      policies.find((row) => matches(row, where)) ?? null,
    ),
  };
  const versionRepo = {
    create: jest.fn((data: Partial<PolicyVersion>) => ({ ...data }) as PolicyVersion),
    save: jest.fn(async (version: PolicyVersion) => {
      versions.push(version);
      return version;
    }),
    find: jest.fn(async ({ where }: { where: Partial<PolicyVersion> }) =>
      versions.filter((row) => matches(row, where)).sort((a, b) => a.version - b.version),
    ),
    findOneBy: jest.fn(async (where: Partial<PolicyVersion>) =>
      versions.find((row) => matches(row, where)) ?? null,
    ),
    existsBy: jest.fn(async (where: Partial<PolicyVersion>) => versions.some((row) => matches(row, where))),
  };
  const manager = {
    getRepository: (entity: unknown) => (entity === PolicyVersion ? versionRepo : policyRepo),
  };
  const dataSource = {
    transaction: jest.fn(async (work: (m: typeof manager) => Promise<unknown>) => work(manager)),
  };
  const service = new PoliciesService(
    policyRepo as unknown as Repository<VerificationPolicy>,
    versionRepo as unknown as Repository<PolicyVersion>,
    dataSource as unknown as DataSource,
  );
  return { service, policies, versions, policyRepo, versionRepo };
}

const dto = {
  name: 'code review',
  verificationClass: VerificationClass.CLASS_1,
  selectionRule: { region: 'eu', capabilities: ['llm'] },
  verificationMethod: 'llm-judge',
  quorumThreshold: 2,
  price: '0.5',
};

describe('PoliciesService', () => {
  it('stores the reputation minimum with four decimals, none by default', async () => {
    const { service } = build();

    expect((await service.create(dto)).minReputationScore).toBe('0.0000');
  });

  it('writes version 1 with a content hash when a policy is created', async () => {
    const { service, versions } = build();

    const policy = await service.create({ ...dto, minReputationScore: 0.75 });

    expect(policy.version).toBe(1);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ policyId: ID, version: 1 });
    expect(versions[0].snapshot).toMatchObject({ minReputationScore: '0.7500', price: '0.500000000000000000' });
    expect(versions[0].contentHash).toBe(hashSnapshot(snapshotOf(policy)));
    expect(versions[0].contentHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('writes the next version on a change and keeps the old one as it was', async () => {
    const { service, versions } = build();
    await service.create(dto);

    const updated = await service.update(ID, { quorumThreshold: 3, minReputationScore: 0.6 });

    expect(updated.version).toBe(2);
    expect(versions.map((v) => [v.version, v.snapshot.quorumThreshold, v.snapshot.minReputationScore])).toEqual([
      [1, 2, '0.0000'],
      [2, 3, '0.6000'],
    ]);
    expect(versions[0].contentHash).not.toBe(versions[1].contentHash);
    expect((await service.versions(ID)).map((v) => v.version)).toEqual([1, 2]);
    expect((await service.findVersion(ID, 1)).snapshot.quorumThreshold).toBe(2);
  });

  it('does not create a version for a change that changes nothing', async () => {
    const { service, versions } = build();
    await service.create(dto);

    const same = await service.update(ID, { quorumThreshold: 2, price: '0.500' });

    expect(same.version).toBe(1);
    expect(versions).toHaveLength(1);
  });

  it('hashes the same rules the same way whatever the key order', () => {
    const a = snapshotOf({ ...dto, selectionRule: { a: 1, b: { c: 2, d: 3 } } } as never);
    const b = snapshotOf({ ...dto, selectionRule: { b: { d: 3, c: 2 }, a: 1 } } as never);

    expect(hashSnapshot(a)).toBe(hashSnapshot(b));
  });

  it('pins the current version, or a requested one that exists', async () => {
    const { service, versions } = build();
    await service.create(dto);
    await service.update(ID, { quorumThreshold: 3 });

    expect(await service.pinFor(ID)).toEqual({ version: 2, contentHash: versions[1].contentHash });
    expect(await service.pinFor(ID, 1)).toEqual({ version: 1, contentHash: versions[0].contentHash });
    await expect(service.pinFor(ID, 7)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.pinFor('policy-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.pinFor(OTHER)).toBeNull();
    expect(await service.pinFor('policy-1')).toBeNull();
  });

  it('reads the rules of a pinned version, falling back to the current policy', async () => {
    const { service } = build();
    await service.create(dto);
    await service.update(ID, { minReputationScore: 0.9 });

    expect((await service.rulesFor(ID, 1))?.minReputationScore).toBe('0.0000');
    expect((await service.rulesFor(ID))?.minReputationScore).toBe('0.9000');
    expect((await service.rulesFor(ID, 99))?.minReputationScore).toBe('0.9000');
    expect(await service.rulesFor('policy-1', 1)).toBeNull();
  });

  it('records a version for policies written before versions existed', async () => {
    const { service, versions } = build([
      { ...dto, id: ID, version: 4, minReputationScore: '0.2000' } as Partial<VerificationPolicy>,
    ]);

    await service.onApplicationBootstrap();
    await service.onApplicationBootstrap();

    expect(versions.map((v) => [v.policyId, v.version])).toEqual([[ID, 4]]);
  });

  it('finds a policy by id, or null without querying for an impossible id', async () => {
    const { service, policyRepo } = build();
    await service.create(dto);

    expect(await service.findById(ID)).toMatchObject({ name: 'code review' });
    expect(await service.findById(OTHER)).toBeNull();
    policyRepo.findOneBy.mockClear();
    expect(await service.findById('policy-1')).toBeNull();
    expect(policyRepo.findOneBy).not.toHaveBeenCalled();
  });

  it('reports a missing policy or version as not found', async () => {
    const { service } = build();

    await expect(service.findOne(ID)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.update(ID, { name: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.versions(ID)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.findVersion(ID, 1)).rejects.toBeInstanceOf(NotFoundException);
  });
});
