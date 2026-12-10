import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { OmitType, PartialType, PickType } from '@nestjs/mapped-types';

export class OpportunityInputDto {
  @IsString() @IsNotEmpty() @MaxLength(500) propertyName!: string;
  @IsOptional() @IsString() @MaxLength(500) linkedPropertyName?: string | null;
  @IsOptional() @IsString() @MaxLength(100) estimateNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(40) estimateAmount?: string | null;
  @IsOptional() @IsString() @MaxLength(80) status?: string | null;
  @IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(200, { each: true }) categories?: string[];
  @ValidateIf((_body, value) => value !== undefined)
  @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsUUID('4', { each: true }) subcategoryIds?: string[];
  @IsOptional() @IsString() @MaxLength(300) contractor?: string | null;
  @IsOptional() @IsString() @MaxLength(30000) name?: string | null;
  @IsOptional() @IsString() creationDate?: string | null;
  @IsOptional() @IsString() @MaxLength(300) requestedBy?: string | null;
  @IsOptional() @IsString() approvalDate?: string | null;
  @IsOptional() @IsString() @MaxLength(500) approvedBy?: string | null;
  @IsOptional() @IsString() @MaxLength(120) purchaseOrder?: string | null;
  @IsOptional() @IsString() estimatedRepairDate?: string | null;
  @IsOptional() @IsBoolean() inSkimmer?: boolean | null;
  @IsOptional() @IsString() @MaxLength(2000) assignedTechnician?: string | null;
  @IsOptional() @IsString() actualRepairDate?: string | null;
  @IsOptional() @IsString() @MaxLength(100) invoiceNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(40) invoiceAmount?: string | null;
  @IsOptional() @IsString() invoiceDate?: string | null;
  @IsOptional() @IsString() @MaxLength(100) approvalTime?: string | null;
  @IsOptional() @IsString() @MaxLength(100) repairTime?: string | null;
  @IsOptional() @IsString() @MaxLength(100) invoiceTime?: string | null;
}
export class UpdateOpportunityDto extends PartialType(OpportunityInputDto) {}
export class OpportunityCommentDto {
  @IsString() @Matches(/\S/) @MaxLength(2000) body!: string;
}
export class UpdateOpportunityWorkDto extends OmitType(UpdateOpportunityDto, ['invoiceNumber', 'invoiceAmount', 'invoiceDate', 'invoiceTime'] as const) {}
export const recordedInvoiceFields = ['invoiceNumber', 'invoiceAmount', 'invoiceDate'] as const;
export class UpdateRecordedInvoiceDto extends PickType(UpdateOpportunityDto, [
  'propertyName', 'estimateNumber', 'name', 'creationDate', 'approvalDate', 'actualRepairDate',
  'assignedTechnician', 'estimateAmount', ...recordedInvoiceFields,
] as const) {}
export class UpdateOpportunityStatusDto {
  @ValidateIf((_body, status) => status !== null) @IsString() @MaxLength(80) status!: string | null;
}
export class RecordOpportunityInvoiceDto {
  @IsString() @Matches(/\S/) @MaxLength(100) invoiceNumber!: string;
  @IsString() @Matches(/^\d{1,12}(?:\.\d{1,2})?$/) invoiceAmount!: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) invoiceDate!: string;
}
export class OpportunityMailSettingsDto {
  @IsBoolean() enabled!: boolean;
}
export class LinkOpportunityEmailDto {
  @IsString() @IsNotEmpty() @MaxLength(100) opportunityId!: string;
}
export class OpportunityCategoryNameDto {
  @IsString() @Matches(/\S/) @MaxLength(120) name!: string;
}
export class OpportunityContractorNameDto {
  @IsString() @Matches(/\S/) @MaxLength(300) name!: string;
}
export class AutomationOpportunityDto extends OmitType(OpportunityInputDto, ['subcategoryIds'] as const) {
  @IsString() @IsNotEmpty() @MaxLength(1000) externalId!: string;
  @IsEmail() mailbox!: string;
  @IsISO8601({ strict: true }) receivedAt!: string;
}
export class OpportunityQueryDto {
  @IsOptional() @IsString() @MaxLength(500) search?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() property?: string;
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() contractor?: string;
  @IsOptional() @IsString() technician?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsIn(['creationDate', 'propertyName', 'estimateAmount', 'status', 'approvalDate', 'actualRepairDate', 'invoiceDate']) sort?: string;
  @IsOptional() @IsIn(['asc', 'desc']) direction?: 'asc' | 'desc';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(100) limit = 25;
}
export class RecordedInvoiceQueryDto extends PickType(OpportunityQueryDto, ['search', 'page', 'limit'] as const) {}
