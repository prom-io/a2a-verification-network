import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReputationScore } from './entities/reputation-score.entity';
import { ReputationEvent } from './entities/reputation-event.entity';
import { ReputationQueryService } from './reputation-query.service';
import { ReputationController } from './reputation.controller';
import { ReputationService } from './reputation.service';

@Module({
  imports: [TypeOrmModule.forFeature([ReputationScore, ReputationEvent])],
  controllers: [ReputationController],
  providers: [ReputationService, ReputationQueryService],
  exports: [ReputationService],
})
export class ReputationModule {}
