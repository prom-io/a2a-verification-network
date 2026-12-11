import { ethers } from 'ethers';
import { VerdictOutcome } from '../verdicts/entities/verdict.entity';
import { computeCommitHash, recoverCommitSigner } from './commitment';

const SALT = ethers.id('salt');

describe('computeCommitHash', () => {
  it('matches the packed keccak a validator node computes', () => {
    const expected = ethers.keccak256(
      ethers.concat([
        ethers.toUtf8Bytes('job-1'),
        ethers.toUtf8Bytes('validator-1'),
        ethers.toUtf8Bytes('accept'),
        SALT,
      ]),
    );

    expect(computeCommitHash('job-1', 'validator-1', VerdictOutcome.ACCEPT, SALT)).toBe(expected);
  });

  it('changes with every part of the preimage', () => {
    const base = computeCommitHash('job-1', 'validator-1', VerdictOutcome.ACCEPT, SALT);

    expect(computeCommitHash('job-2', 'validator-1', VerdictOutcome.ACCEPT, SALT)).not.toBe(base);
    expect(computeCommitHash('job-1', 'validator-2', VerdictOutcome.ACCEPT, SALT)).not.toBe(base);
    expect(computeCommitHash('job-1', 'validator-1', VerdictOutcome.REJECT, SALT)).not.toBe(base);
    expect(
      computeCommitHash('job-1', 'validator-1', VerdictOutcome.ACCEPT, ethers.id('other')),
    ).not.toBe(base);
  });

  it('refuses a salt that is not 32 bytes', () => {
    expect(() => computeCommitHash('job-1', 'validator-1', VerdictOutcome.ACCEPT, '0x1234')).toThrow();
  });
});

describe('recoverCommitSigner', () => {
  it('recovers the address that signed the commit hash', async () => {
    const wallet = ethers.Wallet.createRandom();
    const hash = computeCommitHash('job-1', 'validator-1', VerdictOutcome.PARTIAL, SALT);
    const signature = await wallet.signMessage(ethers.getBytes(hash));

    expect(recoverCommitSigner(hash, signature)).toBe(wallet.address);
  });

  it('recovers a different address for a different hash', async () => {
    const wallet = ethers.Wallet.createRandom();
    const hash = computeCommitHash('job-1', 'validator-1', VerdictOutcome.PARTIAL, SALT);
    const other = computeCommitHash('job-2', 'validator-1', VerdictOutcome.PARTIAL, SALT);
    const signature = await wallet.signMessage(ethers.getBytes(hash));

    expect(recoverCommitSigner(other, signature)).not.toBe(wallet.address);
  });
});
