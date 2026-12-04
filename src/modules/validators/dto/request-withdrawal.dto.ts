import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class RequestWithdrawalDto {
  @ApiProperty({ description: 'Amount of bonded stake to withdraw, in wei as a decimal string' })
  @IsString()
  @Matches(/^[1-9]\d*$/, { message: 'amount must be a positive integer string (wei)' })
  @MaxLength(78, { message: 'amount does not fit into uint256' })
  amount!: string;
}
