import { ConfigService } from '@nestjs/config';
import { BlockchainService, GasAboveCapError } from './blockchain.service';

const GWEI = 10n ** 9n;

function build(settings: Record<string, unknown>, fees: { maxFeePerGas: bigint | null; gasPrice: bigint | null }) {
  const config = { get: jest.fn((key: string, fallback?: unknown) => settings[key] ?? fallback) };
  const service = new BlockchainService(config as unknown as ConfigService);
  service.onModuleInit();
  const getFeeData = jest.fn(async () => fees);
  Object.assign(service.getProvider(), { getFeeData });
  return { service, getFeeData };
}

describe('BlockchainService fee cap', () => {
  it('lets a transaction through while the fee is under the profile cap', async () => {
    const { service } = build({ 'network.maxFeePerGasGwei': 50 }, { maxFeePerGas: 30n * GWEI, gasPrice: null });

    await expect(service.assertGasWithinCap()).resolves.toBeUndefined();
  });

  it('refuses while the fee is above it, with an error callers can recognise', async () => {
    const { service } = build({ 'network.maxFeePerGasGwei': 50 }, { maxFeePerGas: 80n * GWEI, gasPrice: null });

    const error = await service.assertGasWithinCap().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GasAboveCapError);
    expect(error).toMatchObject({
      code: 'GAS_PRICE_ABOVE_CAP',
      message: 'Network fee 80 gwei is above the cap of 50 gwei',
    });
  });

  it('falls back to the legacy gas price on chains without EIP-1559', async () => {
    const { service } = build({ 'network.maxFeePerGasGwei': 5 }, { maxFeePerGas: null, gasPrice: 6n * GWEI });

    await expect(service.assertGasWithinCap()).rejects.toBeInstanceOf(GasAboveCapError);
  });

  it('does not ask the node at all without a cap', async () => {
    const { service, getFeeData } = build({}, { maxFeePerGas: 1000n * GWEI, gasPrice: null });

    await service.assertGasWithinCap();

    expect(getFeeData).not.toHaveBeenCalled();
  });
});
