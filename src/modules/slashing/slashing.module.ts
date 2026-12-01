import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ValidatorsModule } from '../validators/validators.module';
import { VerdictsModule } from '../verdicts/verdicts.module';
import { ReputationModule } from '../reputation/reputation.module';
import { JobsModule } from '../jobs/jobs.module';
import { SlashingReward } from './entities/slashing-reward.entity';
import { SlashingRewardsService } from './slashing-rewards.service';
import { SlashingProposal } from './entities/slashing-proposal.entity';
import { SlashingController } from './slashing.controller';
import { SlashingService } from './slashing.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([SlashingProposal, SlashingReward]),
    ValidatorsModule,
    VerdictsModule,
    ReputationModule,
    JobsModule,
  ],
  controllers: [SlashingController],
  providers: [SlashingService, SlashingRewardsService],
  exports: [SlashingService],
})
export class SlashingModule {}
