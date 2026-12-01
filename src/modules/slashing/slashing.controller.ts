import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DecideSlashingDto } from './dto/decide-slashing.dto';
import { SlashingProposalStatus } from './entities/slashing-proposal.entity';
import { SlashingService } from './slashing.service';
import { SlashingRewardsService } from './slashing-rewards.service';
import { MarkRewardsPaidDto } from './dto/mark-paid.dto';

@ApiTags('slashing')
@Controller('slashing/proposals')
export class SlashingController {
  constructor(
    private readonly slashingService: SlashingService,
    private readonly rewardsService: SlashingRewardsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List slashing proposals' })
  @ApiQuery({ name: 'status', required: false, enum: SlashingProposalStatus })
  @ApiQuery({ name: 'validatorId', required: false })
  @ApiQuery({ name: 'disputeId', required: false })
  findAll(
    @Query('status', new ParseEnumPipe(SlashingProposalStatus, { optional: true }))
    status?: SlashingProposalStatus,
    @Query('validatorId') validatorId?: string,
    @Query('disputeId') disputeId?: string,
  ) {
    return this.slashingService.findAll({ status, validatorId, disputeId });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a slashing proposal' })
  @ApiResponse({ status: 404, description: 'Proposal not found' })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.slashingService.findOne(id);
  }

  @Get(':id/rewards')
  @ApiOperation({ summary: 'Reward shares of an executed slash: honest validators and treasury' })
  rewards(@Param('id', ParseUUIDPipe) id: string) {
    return this.rewardsService.list({ proposalId: id });
  }

  @Post(':id/distribute')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record the reward split of an executed slash whose shares are missing' })
  @ApiResponse({ status: 409, description: 'Not executed, or rewards already recorded' })
  distribute(@Param('id', ParseUUIDPipe) id: string) {
    return this.slashingService.distribute(id);
  }

  @Patch(':id/rewards/paid')
  @ApiOperation({ summary: 'Mark the pending reward shares of a slash as paid by a transaction' })
  @ApiResponse({ status: 404, description: 'No pending rewards' })
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarkRewardsPaidDto) {
    return this.rewardsService.markPaid(id, dto.txHash);
  }

  @Patch(':id/approve')
  @ApiOperation({ summary: 'Approve a proposal: reduce the validator stake and split it as rewards' })
  @ApiResponse({ status: 200, description: 'Proposal approved, stake reduced' })
  @ApiResponse({ status: 409, description: 'Proposal already decided' })
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideSlashingDto) {
    return this.slashingService.approve(id, dto);
  }

  @Patch(':id/reject')
  @ApiOperation({ summary: 'Reject a proposal and leave the stake untouched' })
  @ApiResponse({ status: 200, description: 'Proposal rejected' })
  @ApiResponse({ status: 409, description: 'Proposal already decided' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideSlashingDto) {
    return this.slashingService.reject(id, dto);
  }
}
