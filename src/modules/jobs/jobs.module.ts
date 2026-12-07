import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VerificationJob } from './entities/verification-job.entity';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { JobQueueService } from './job-queue.service';
import { CoordinatorModule } from '../coordinator/coordinator.module';
import { PoliciesModule } from '../policies/policies.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([VerificationJob]),
    forwardRef(() => CoordinatorModule),
    PoliciesModule,
  ],
  controllers: [JobsController],
  providers: [JobsService, JobQueueService],
  exports: [JobsService, JobQueueService],
})
export class JobsModule {}
