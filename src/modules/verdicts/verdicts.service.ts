import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { LessThan, Repository } from 'typeorm';
import { ethers } from 'ethers';
import { Verdict, VerdictOutcome } from './entities/verdict.entity';
import { BlockchainService } from '../../common/blockchain/blockchain.service';
import { VERDICT_REGISTRY_ABI } from '../../common/blockchain/abis/verdict-registry.abi';
import {
  confirmationsForChain,
  waitForFinality,
} from '../../common/blockchain/confirmation-policy';

@Injectable()
export class VerdictsService {
  private readonly logger = new Logger(VerdictsService.name);
  private readonly verdictRegistryAddress: string;

  constructor(
    @InjectRepository(Verdict)
    private readonly verdictRepo: Repository<Verdict>,
    private readonly blockchainService: BlockchainService,
    private readonly configService: ConfigService,
  ) {
    this.verdictRegistryAddress = this.configService.get<string>('VERDICT_REGISTRY_ADDRESS', '');
  }

  async findBySessionId(sessionId: string): Promise<Verdict> {
    const verdict = await this.verdictRepo.findOneBy({ sessionId });
    if (!verdict) throw new NotFoundException(`Verdict for session ${sessionId} not found`);
    return verdict;
  }

  /** Same lookup for callers that treat a missing verdict as a normal case. */
  async findOptionalBySessionId(sessionId: string): Promise<Verdict | null> {
    return this.verdictRepo.findOneBy({ sessionId });
  }

  /** The verdict issued for a job, if any; served by IDX_verdicts_jobId. */
  async findByJobId(jobId: string): Promise<Verdict> {
    const verdict = await this.verdictRepo.findOneBy({ jobId });
    if (!verdict) throw new NotFoundException(`Verdict for job ${jobId} not found`);
    return verdict;
  }

  /** Most recent verdicts first; served by IDX_verdicts_publishedAt. */
  async findRecent(limit = 50, before?: Date): Promise<Verdict[]> {
    return this.verdictRepo.find({
      where: before ? { publishedAt: LessThan(before) } : {},
      order: { publishedAt: 'DESC' },
      take: limit,
    });
  }

  async findAll(): Promise<Verdict[]> {
    return this.verdictRepo.find();
  }

  /** Confirmations and wait ceiling of the network profile in use. */
  finalityOptions(): { confirmations: number; timeoutMs?: number } {
    const chainId = this.configService.get<number>('deployments.chainId', 31337);
    const confirmations = confirmationsForChain(
      chainId,
      this.configService.get<number>('network.confirmations'),
    );
    const timeoutMs = Number(this.configService.get('network.finalityTimeoutMs', 0));
    return timeoutMs > 0 ? { confirmations, timeoutMs } : { confirmations };
  }

  async createAndPublish(params: {
    sessionId: string;
    jobId: string;
    outcome: VerdictOutcome;
    payableAmount: string;
    metaHash: string;
    validatorIds: string[];
  }): Promise<Verdict & { txHash?: string }> {
    const verdict = this.verdictRepo.create({
      sessionId: params.sessionId,
      jobId: params.jobId,
      outcome: params.outcome,
      payableAmount: params.payableAmount,
      metaHash: params.metaHash,
      signatures: params.validatorIds,
    });
    const saved = await this.verdictRepo.save(verdict);

    let txHash: string | undefined;
    if (this.verdictRegistryAddress) {
      try {
        const contract = this.blockchainService.getContract(this.verdictRegistryAddress, VERDICT_REGISTRY_ABI);
        const sessionIdBytes = ethers.keccak256(ethers.toUtf8Bytes(params.sessionId));
        const outcomeEnum = params.outcome === VerdictOutcome.ACCEPT ? 0 : params.outcome === VerdictOutcome.PARTIAL ? 1 : 2;
        const metaHashBytes = ethers.keccak256(ethers.toUtf8Bytes(params.metaHash));
        const walletAddress = await this.blockchainService.getWalletAddress();
        await this.blockchainService.assertGasWithinCap();
        // Serialised through the nonce manager: two verdicts published at the
        // same time otherwise read the same pending nonce and one replaces the
        // other, leaving a verdict logged as published that never landed.
        const tx = await this.blockchainService.submitTransaction((nonce) =>
          contract.postVerdict(
            sessionIdBytes,
            outcomeEnum,
            ethers.parseEther(params.payableAmount || '0'),
            metaHashBytes,
            [walletAddress],
            { nonce },
          ),
        );
        // Wait for finality rather than a single confirmation: the payment
        // rail settles against this verdict, and settling against one that a
        // reorg later removes cannot be undone.
        const receipt = await waitForFinality(
          this.blockchainService.getProvider(),
          tx.hash,
          this.finalityOptions(),
          this.logger,
        );
        txHash = receipt.hash;
        this.logger.log(`Verdict for session ${params.sessionId} published on-chain, tx: ${txHash}`);
      } catch (error: any) {
        this.logger.error(`On-chain verdict publish failed: ${error.message}`);
      }
    }

    return { ...saved, txHash };
  }
}
