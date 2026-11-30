import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { EntityType } from '../entities/reputation-score.entity';

export class LeaderboardQueryDto extends PaginationDto {
  @ApiPropertyOptional({ enum: EntityType, default: EntityType.VALIDATOR })
  @IsOptional()
  @IsEnum(EntityType)
  type?: EntityType = EntityType.VALIDATOR;
}

export class DistributionQueryDto {
  @ApiPropertyOptional({ enum: EntityType, default: EntityType.VALIDATOR })
  @IsOptional()
  @IsEnum(EntityType)
  type?: EntityType = EntityType.VALIDATOR;
}

export class HistoryQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 50;

  @ApiPropertyOptional({ description: 'Only observations before this time (ISO 8601), for paging back' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  before?: Date;
}
