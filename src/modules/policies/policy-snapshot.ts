import { createHash } from 'crypto';
import { VerificationClass, VerificationPolicy } from './entities/verification-policy.entity';

/** The rules of a policy that decide how a job is verified; everything a version freezes. */
export interface PolicySnapshot {
  name: string;
  verificationClass: VerificationClass;
  selectionRule: Record<string, unknown>;
  verificationMethod: string;
  quorumThreshold: number;
  price: string;
  disputeEscalation: Record<string, unknown>;
  evidenceRequirements: Record<string, unknown>;
  metadataUri: string | null;
  metadataHash: string | null;
  minReputationScore: string;
}

export function snapshotOf(policy: VerificationPolicy): PolicySnapshot {
  return {
    name: policy.name,
    verificationClass: policy.verificationClass,
    selectionRule: policy.selectionRule ?? {},
    verificationMethod: policy.verificationMethod,
    quorumThreshold: Number(policy.quorumThreshold),
    // Decimal columns come back as strings with the column scale; normalise
    // so the same price always hashes the same, read back or freshly set.
    price: normaliseDecimal(policy.price, 18),
    disputeEscalation: policy.disputeEscalation ?? {},
    evidenceRequirements: policy.evidenceRequirements ?? {},
    metadataUri: policy.metadataUri ?? null,
    metadataHash: policy.metadataHash ?? null,
    minReputationScore: normaliseDecimal(policy.minReputationScore, 4),
  };
}

function normaliseDecimal(value: string | number | null | undefined, scale: number): string {
  const parsed = Number(value ?? 0);
  return (Number.isFinite(parsed) ? parsed : 0).toFixed(scale);
}

/** JSON with object keys sorted at every level, so equal content serialises identically. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Content hash of a version: anyone holding the snapshot can recompute it and
 * check that a job was verified under exactly these rules.
 */
export function hashSnapshot(snapshot: PolicySnapshot): string {
  return `0x${createHash('sha256').update(canonicalJson(snapshot)).digest('hex')}`;
}
