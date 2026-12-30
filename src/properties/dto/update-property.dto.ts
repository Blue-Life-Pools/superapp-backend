import { Type } from 'class-transformer';
import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsArray, IsDateString, IsOptional, IsUUID, Matches, ValidateNested } from 'class-validator';
import { CreatePropertyDto } from './create-property.dto';
import { CreateWaterBodyDto } from './create-water-body.dto';

class UpdateWaterBodyDto extends CreateWaterBodyDto {
  @IsOptional()
  @IsUUID()
  id?: string;
}

export class UpdatePropertyDto extends PartialType(OmitType(CreatePropertyDto, ['waterBodies'] as const)) {
  @IsOptional()
  @IsDateString({ strict: true, strictSeparator: true })
  expectedUpdatedAt?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Service start date must use YYYY-MM-DD.' })
  serviceStartDate?: string | null;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Termination notice date must use YYYY-MM-DD.' })
  terminationNoticeDate?: string | null;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Last service date must use YYYY-MM-DD.' })
  lastServiceDate?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateWaterBodyDto)
  waterBodies?: UpdateWaterBodyDto[];
}
