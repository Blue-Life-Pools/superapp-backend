import { IsNumber, IsOptional, Matches, Max, Min, ValidateIf } from 'class-validator';

const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const maxMonthlyFee = 9_999_999_999.99;

export class PropertyMonthlyFeeQueryDto {
  @IsOptional()
  @Matches(monthPattern)
  month?: string;
}

export class UpdatePropertyMonthlyFeeDto {
  @Matches(monthPattern)
  month!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(maxMonthlyFee)
  amount!: number;

  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(maxMonthlyFee)
  expectedAmount!: number | null;
}
