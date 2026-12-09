import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { VerdictsService } from './verdicts.service';
import { RecentVerdictsQueryDto } from './dto/recent-verdicts.dto';

@ApiTags('verdicts')
@Controller('verdicts')
export class VerdictsController {
  constructor(private readonly verdictsService: VerdictsService) {}

  // Literal routes first, so they are not read as a session id.
  @Get('recent')
  @ApiOperation({ summary: 'Most recent verdicts, newest first' })
  recent(@Query() query: RecentVerdictsQueryDto) {
    return this.verdictsService.findRecent(query.limit, query.before);
  }

  @Get('by-job/:jobId')
  @ApiOperation({ summary: 'Get the verdict issued for a job' })
  @ApiResponse({ status: 404, description: 'No verdict for the job' })
  findByJobId(@Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.verdictsService.findByJobId(jobId);
  }

  @Get(':sessionId')
  @ApiOperation({ summary: 'Get verdict by session ID' })
  findBySessionId(@Param('sessionId') sessionId: string) {
    return this.verdictsService.findBySessionId(sessionId);
  }

  @Get()
  @ApiOperation({ summary: 'List all verdicts' })
  findAll() {
    return this.verdictsService.findAll();
  }
}
