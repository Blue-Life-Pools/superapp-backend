import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Patch } from '@nestjs/common';
import { Prisma, type OpportunityEstimateContact } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested, isEmail } from 'class-validator';
import { Roles } from '../auth/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';

class EstimateContactCellDto {
  @IsUUID()
  propertyId!: string;

  @IsIn(['emails', 'comment'])
  field!: 'emails' | 'comment';

  @IsString()
  @MaxLength(5000)
  value!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  expectedValue?: string | null;
}

class EstimateContactEditsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => EstimateContactCellDto)
  cells!: EstimateContactCellDto[];
}

const activeProperty = { deletedAt: null, lifecycleStatus: { not: 'INACTIVE' } } as const;

function normalizeEmails(value: string) {
  const addresses = new Map<string, string>();
  for (const address of value.split(/[,;\s]+/).filter(Boolean)) {
    if (!isEmail(address)) throw new BadRequestException(`Invalid email address: ${address}`);
    const key = address.toLowerCase();
    if (!addresses.has(key)) addresses.set(key, address);
  }
  return [...addresses.values()].join('\n');
}

@Controller('opportunities/estimate-contacts')
@Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
export class OpportunityEstimateContactsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list() {
    return this.prisma.opportunityEstimateContact.findMany({ where: { property: activeProperty } });
  }

  @Patch()
  async save(@Body() body: EstimateContactEditsDto) {
    const updates = new Map<string, { emails?: string; comment?: string }>();
    for (const { propertyId, field, value } of body.cells) {
      const update = updates.get(propertyId) ?? {};
      update[field] = field === 'emails' ? normalizeEmails(value) : value.trim();
      updates.set(propertyId, update);
    }

    try {
      return await this.prisma.$transaction(async tx => {
        const ids = [...updates.keys()].sort();
        const count = await tx.property.count({ where: { id: { in: ids }, ...activeProperty } });
        if (count !== ids.length) throw new NotFoundException('A property is no longer available in this directory.');
        for (const { propertyId, field, expectedValue } of body.cells) {
          if (expectedValue === undefined) continue;
          const entry = await tx.opportunityEstimateContact.findUnique({ where: { propertyId } });
          const current = field === 'emails' ? entry?.emails ?? null : entry?.comment ?? '';
          if (current !== expectedValue) throw new ConflictException('The source cell changed. Reload the page before moving it.');
        }

        const saved: OpportunityEstimateContact[] = [];
        for (const propertyId of ids) {
          const values = updates.get(propertyId)!;
          saved.push(await tx.opportunityEstimateContact.upsert({
            where: { propertyId },
            create: { propertyId, ...values },
            update: values,
          }));
        }
        return saved;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('Another edit was saved at the same time. Reload the page and try again.');
      }
      throw error;
    }
  }
}
