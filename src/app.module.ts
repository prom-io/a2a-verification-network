import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { SecurityHeadersMiddleware } from './common/middleware/security-headers.middleware';
import { CsrfMiddleware } from './common/middleware/csrf.middleware';
import { RequestIdMiddleware } from './common/logging/request-id.middleware';
import { PinoLoggerService } from './common/logging/pino-logger.service';
import { AuthModule } from './common/auth/auth.module';
import { databaseConfigFactory } from './config/database.config';
import { throttlerConfigFactory } from './config/throttler.config';
import blockchainConfig from './config/blockchain.config';
import securityConfig from './config/security.config';
import deploymentsConfig from './config/deployments.config';
import reputationConfig from './config/reputation.config';
import quorumConfig from './config/quorum.config';
import networkConfig from './config/network.config';
import { validateConfig } from './config/config-validation';
import { BlockchainModule } from './common/blockchain/blockchain.module';
import { HealthModule } from './modules/health/health.module';
import { ValidatorsModule } from './modules/validators/validators.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { CoordinatorModule } from './modules/coordinator/coordinator.module';
import { VerdictsModule } from './modules/verdicts/verdicts.module';
import { DisputesModule } from './modules/disputes/disputes.module';
import { ReputationModule } from './modules/reputation/reputation.module';
import { PoliciesModule } from './modules/policies/policies.module';
import { CommitRevealModule } from './modules/commit-reveal/commit-reveal.module';
import { SlashingModule } from './modules/slashing/slashing.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { EligibilityModule } from './modules/eligibility/eligibility.module';
import { OpsModule } from './modules/ops/ops.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Runs before any module is built; refuses unsafe mainnet settings.
      validate: validateConfig,
      load: [
        blockchainConfig,
        networkConfig,
        securityConfig,
        deploymentsConfig,
        reputationConfig,
        quorumConfig,
      ],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: databaseConfigFactory,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: throttlerConfigFactory,
    }),
    AuthModule,
    OpsModule,
    BlockchainModule,
    HealthModule,
    ValidatorsModule,
    JobsModule,
    CoordinatorModule,
    VerdictsModule,
    DisputesModule,
    ReputationModule,
    PoliciesModule,
    CommitRevealModule,
    SlashingModule,
    WebhooksModule,
    EligibilityModule,
  ],
  providers: [
    PinoLoggerService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
  exports: [PinoLoggerService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // RequestIdMiddleware first: it opens the async context that every later
    // log line reads the correlation id from.
    consumer
      .apply(RequestIdMiddleware, SecurityHeadersMiddleware, CsrfMiddleware)
      .forRoutes('*');
  }
}
