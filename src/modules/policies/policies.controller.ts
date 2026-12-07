import { Controller, Get, Post, Put, Param, Body, ParseIntPipe, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PoliciesService } from './policies.service';
import { CreatePolicyDto } from './dto/create-policy.dto';
import { UpdatePolicyDto } from './dto/update-policy.dto';

@ApiTags('policies')
@Controller('policies')
export class PoliciesController {
  constructor(private readonly policiesService: PoliciesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new verification policy (version 1)' })
  @ApiResponse({ status: 201, description: 'Policy created' })
  create(@Body() dto: CreatePolicyDto) {
    return this.policiesService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all verification policies at their current version' })
  findAll() {
    return this.policiesService.findAll();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get policy by ID' })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  findOne(@Param('id') id: string) {
    return this.policiesService.findOne(id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Change the rules of a policy; writes the next version' })
  @ApiResponse({ status: 200, description: 'Policy at its new (or unchanged) version' })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePolicyDto) {
    return this.policiesService.update(id, dto);
  }

  @Get(':id/versions')
  @ApiOperation({ summary: 'Every version of a policy with its content hash, oldest first' })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  versions(@Param('id', ParseUUIDPipe) id: string) {
    return this.policiesService.versions(id);
  }

  @Get(':id/versions/:version')
  @ApiOperation({ summary: 'One frozen version of a policy' })
  @ApiResponse({ status: 404, description: 'No such version' })
  version(@Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.policiesService.findVersion(id, version);
  }
}
