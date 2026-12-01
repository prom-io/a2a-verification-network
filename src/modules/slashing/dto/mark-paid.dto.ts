import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

export class MarkRewardsPaidDto {
  @ApiProperty({ description: 'Hash of the SlashingRewards.distributeRewards transaction' })
  @Matches(/^0x[0-9a-fA-F]{64}$/, { message: 'txHash must be a 0x-prefixed 32-byte hash' })
  txHash!: string;
}
