import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { ReputationQueryService } from './reputation-query.service';
import {
  DistributionQueryDto,
  HistoryQueryDto,
  LeaderboardQueryDto,
} from './dto/reputation-query.dto';

/**
 * Public, read-only reputation API. Answers are cacheable for a short while:
 * scores move with observations and decay, not from second to second.
 */
@ApiTags('reputation')
@Public()
@Controller('reputation')
export class ReputationController {
  constructor(private readonly queryService: ReputationQueryService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=30')
  @ApiOperation({ summary: 'Entities of one type ranked by effective score, best first' })
  leaderboard(@Query() query: LeaderboardQueryDto) {
    return this.queryService.leaderboard(query.type!, query.page, query.limit);
  }

  // Declared before ':entityId' so 'distribution' is not read as an id.
  @Get('distribution')
  @Header('Cache-Control', 'public, max-age=30')
  @ApiOperation({ summary: 'Count, mean and percentiles of the effective scores of one type' })
  distribution(@Query() query: DistributionQueryDto) {
    return this.queryService.distribution(query.type!);
  }

  @Get(':entityId')
  @Header('Cache-Control', 'public, max-age=30')
  @ApiOperation({ summary: 'Reputation of a validator or agent with its rank and percentile' })
  @ApiResponse({ status: 404, description: 'Entity not found' })
  findByEntityId(@Param('entityId') entityId: string) {
    return this.queryService.profile(entityId);
  }

  @Get(':entityId/history')
  @Header('Cache-Control', 'public, max-age=30')
  @ApiOperation({ summary: 'Observations behind the score, newest first' })
  @ApiResponse({ status: 404, description: 'Entity not found' })
  history(@Param('entityId') entityId: string, @Query() query: HistoryQueryDto) {
    return this.queryService.history(entityId, query.limit, query.before);
  }
}
