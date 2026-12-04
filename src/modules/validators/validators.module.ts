import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Validator } from './entities/validator.entity';
import { ValidatorsController } from './validators.controller';
import { ValidatorsService } from './validators.service';
import { ValidatorAvailabilityService } from './validator-availability.service';
import { ValidatorSetCache } from './validator-set.cache';
import { StakeWithdrawal } from './entities/stake-withdrawal.entity';
import { UnbondingService } from './unbonding.service';

@Module({
  imports: [TypeOrmModule.forFeature([Validator, StakeWithdrawal])],
  controllers: [ValidatorsController],
  providers: [ValidatorsService, ValidatorAvailabilityService, ValidatorSetCache, UnbondingService],
  exports: [ValidatorsService, ValidatorAvailabilityService, UnbondingService],
})
export class ValidatorsModule {}
