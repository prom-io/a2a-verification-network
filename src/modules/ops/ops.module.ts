import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemFlag } from './entities/system-flag.entity';
import { PauseController } from './pause.controller';
import { PauseService } from './pause.service';

/** Global: the pause is checked by jobs, coordinator and commit-reveal alike. */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([SystemFlag])],
  controllers: [PauseController],
  providers: [PauseService],
  exports: [PauseService],
})
export class OpsModule {}
