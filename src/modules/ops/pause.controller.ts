import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PauseDto, ResumeDto } from './dto/pause.dto';
import { PAUSE_SCOPES, PauseScope, PauseService } from './pause.service';

const scopesOf = (scope: string): PauseScope[] =>
  scope === 'all' ? [...PAUSE_SCOPES] : [scope as PauseScope];

@ApiTags('ops')
// An operator stopping an incident must not be rate limited out of it.
@SkipThrottle({ short: true, long: true })
@Controller('ops')
export class PauseController {
  constructor(private readonly pauseService: PauseService) {}

  @Get('pause')
  @ApiOperation({ summary: 'State of the emergency pause per scope' })
  status() {
    return this.pauseService.status();
  }

  @Post('pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop job intake and/or verdict posting' })
  @ApiResponse({ status: 200, description: 'Pause state after the change' })
  pause(@Body() dto: PauseDto) {
    return this.pauseService.pause(scopesOf(dto.scope), dto.reason, dto.actor);
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift the emergency pause' })
  @ApiResponse({ status: 200, description: 'Pause state after the change' })
  @ApiResponse({ status: 409, description: 'The scope is paused by EMERGENCY_PAUSE' })
  resume(@Body() dto: ResumeDto) {
    return this.pauseService.resume(scopesOf(dto.scope), dto.actor);
  }
}
