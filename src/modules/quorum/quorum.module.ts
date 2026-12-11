import { Module } from '@nestjs/common';
import { QuorumTallyService } from './quorum-tally.service';

@Module({
  providers: [QuorumTallyService],
  exports: [QuorumTallyService],
})
export class QuorumModule {}
