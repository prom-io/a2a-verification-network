import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ethers } from 'ethers';
import { withRetry, RetryOptions } from './retry.util';
import { NonceManager } from './nonce-manager';

const GWEI = 10n ** 9n;

export class GasAboveCapError extends Error {
  readonly code = 'GAS_PRICE_ABOVE_CAP';
  constructor(currentWei: bigint, capWei: bigint) {
    super(`Network fee ${currentWei / GWEI} gwei is above the cap of ${capWei / GWEI} gwei`);
    this.name = 'GasAboveCapError';
  }
}

@Injectable()
export class BlockchainService implements OnModuleInit {
  private readonly logger = new Logger(BlockchainService.name);
  private provider!: ethers.JsonRpcProvider;
  private wallet!: ethers.Wallet;
  private nonceManager!: NonceManager;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    const rpcUrl = this.configService.get<string>('blockchain.rpcUrl', 'http://localhost:8545');
    const privateKey = this.configService.get<string>(
      'blockchain.privateKey',
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    );
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
    this.wallet = new ethers.Wallet(privateKey, this.provider);
    this.nonceManager = new NonceManager(this.wallet, this.logger);
    this.logger.log(
      `Blockchain connected: ${rpcUrl}, wallet: ${this.wallet.address}, ` +
        `profile: ${this.configService.get<string>('network.name', 'local')}, ` +
        `confirmations: ${this.configService.get<number>('network.confirmations', 1)}`,
    );
  }

  /**
   * Refuses to send while the network fee is above the profile's cap. The
   * error is transient on purpose: posting is retried later, when the spike
   * is over, instead of paying for it.
   */
  async assertGasWithinCap(): Promise<void> {
    const capGwei = Number(this.configService.get('network.maxFeePerGasGwei', 0));
    if (!(capGwei > 0)) return;
    const capWei = BigInt(Math.round(capGwei * 1e9));
    const fees = await this.provider.getFeeData();
    const current = fees.maxFeePerGas ?? fees.gasPrice;
    if (current !== null && current > capWei) throw new GasAboveCapError(current, capWei);
  }

  getProvider(): ethers.JsonRpcProvider { return this.provider; }
  getWallet(): ethers.Wallet { return this.wallet; }

  getContract(address: string, abi: ethers.InterfaceAbi): ethers.Contract {
    return new ethers.Contract(address, abi, this.wallet);
  }

  async getWalletAddress(): Promise<string> { return this.wallet.address; }

  hashData(data: string): string {
    return ethers.keccak256(ethers.toUtf8Bytes(data));
  }

  async sendWithRetry<T>(operation: () => Promise<T>, options?: RetryOptions): Promise<T> {
    return withRetry(operation, options, this.logger);
  }

  /**
   * Submits a transaction with an explicitly reserved nonce, serialised against
   * every other submission from this wallet. Use this for anything that writes
   * on chain; calling the contract directly races other writers.
   */
  async submitTransaction<T>(send: (nonce: number) => Promise<T>): Promise<T> {
    return this.nonceManager.submit(send);
  }

  /** Forces the next submission to re-read the nonce from the node. */
  resetNonce(): void {
    this.nonceManager.reset();
  }
}
