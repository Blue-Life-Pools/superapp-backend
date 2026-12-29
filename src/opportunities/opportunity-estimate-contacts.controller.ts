import { BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Patch, Req } from '@nestjs/common';
import { Prisma, type OpportunityEstimateContact } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, ValidateNested, isEmail } from 'class-validator';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Roles } from '../auth/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';

class EstimateContactCellDto {
  @IsUUID()
  propertyId!: string;

  @IsIn(['emails', 'comment', 'names'])
  field!: 'emails' | 'comment' | 'names';

  @IsString()
  @MaxLength(30000)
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

class PropertyEstimateRecipientDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MaxLength(200)
  name!: string;
}

class PropertyEstimateApproversDto {
  @IsIn(['HOME', 'COMMERCIAL'])
  source!: 'HOME' | 'COMMERCIAL';

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PropertyEstimateRecipientDto)
  recipients!: PropertyEstimateRecipientDto[];

  @IsString()
  @MaxLength(5000)
  comment!: string;

  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string | null;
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

type CellUpdate = { emails?: string; comment?: string; recipientNames?: Record<string, string> };

function nameUpdates(value: string): Record<string, string> {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new BadRequestException('Enter a name for each email address.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new BadRequestException('Enter a name for each email address.');
  const entries = Object.entries(parsed);
  if (entries.some(([email, name]) => !isEmail(email) || typeof name !== 'string' || name.trim().length > 200)) {
    throw new BadRequestException('Names must use a valid email address and be 200 characters or fewer.');
  }
  return Object.fromEntries(entries.map(([email, name]) => [email.toLowerCase(), (name as string).trim()]));
}

@Controller()
@Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
export class OpportunityEstimateContactsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('opportunities/estimate-contacts')
  @Header('Cache-Control', 'private, no-store')
  list() {
    return this.prisma.opportunityEstimateContact.findMany({ where: { property: activeProperty } });
  }

  @Get('properties/:propertyId/estimate-approvers')
  @Roles('COMMERCIAL', 'CHEMICALS', 'HEALTH', 'REPORTS', 'QUALITY')
  @Header('Cache-Control', 'private, no-store')
  async propertyApprovers(@Param('propertyId', ParseUUIDPipe) propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { opportunityEstimateContact: true },
    });
    if (!property) throw new NotFoundException('Property not found.');
    return { directory: property.opportunityEstimateContact };
  }

  @Patch('properties/:propertyId/estimate-approvers')
  @Roles('COMMERCIAL')
  async savePropertyApprovers(@Param('propertyId', ParseUUIDPipe) propertyId: string, @Body() body: PropertyEstimateApproversDto, @Req() request: AuthenticatedRequest) {
    const recipients = body.recipients.map(({ email, name }) => ({ email: email.trim(), name: name.trim() }));
    if (new Set(recipients.map(({ email }) => email.toLowerCase())).size !== recipients.length) {
      throw new BadRequestException('Each email address may appear only once.');
    }
    const [saved] = await this.saveCells([
      { propertyId, field: 'emails', value: recipients.map(({ email }) => email).join('\n') },
      { propertyId, field: 'names', value: JSON.stringify(Object.fromEntries(recipients.map(({ email, name }) => [email, name]))) },
      { propertyId, field: 'comment', value: body.comment },
    ], request.appUser!, { source: body.source, expectedUpdatedAt: body.expectedUpdatedAt ?? null });
    return saved;
  }

  @Patch('opportunities/estimate-contacts')
  save(@Body() body: EstimateContactEditsDto, @Req() request: AuthenticatedRequest) {
    return this.saveCells(body.cells, request.appUser!);
  }

  private async saveCells(cells: EstimateContactCellDto[], user: { id: string; name: string; email: string }, profile?: { source: 'HOME' | 'COMMERCIAL'; expectedUpdatedAt: string | null }) {
    const updates = new Map<string, CellUpdate>();
    for (const { propertyId, field, value } of cells) {
      const update = updates.get(propertyId) ?? {};
      if (field === 'names') {
        update.recipientNames = { ...update.recipientNames, ...nameUpdates(value) };
      } else {
        if (value.length > 5000) throw new BadRequestException('The cell must be 5,000 characters or fewer.');
        update[field] = field === 'emails' ? normalizeEmails(value) : value.trim();
      }
      updates.set(propertyId, update);
    }

    try {
      return await this.prisma.$transaction(async tx => {
        const ids = [...updates.keys()].sort();
        const count = await tx.property.count({ where: { id: { in: ids }, ...activeProperty } });
        if (count !== ids.length) throw new NotFoundException('A property is no longer available in this directory.');
        const entries = await tx.opportunityEstimateContact.findMany({ where: { propertyId: { in: ids } } });
        const currentByProperty = new Map(entries.map(entry => [entry.propertyId, entry]));
        if (profile && (entries[0]?.updatedAt.toISOString() ?? null) !== profile.expectedUpdatedAt) {
          throw new ConflictException('Estimate approvers changed elsewhere. Reload this profile before saving.');
        }
        for (const { propertyId, field, expectedValue } of cells) {
          if (expectedValue === undefined) continue;
          const entry = currentByProperty.get(propertyId);
          const current = field === 'emails' ? entry?.emails ?? null : entry?.comment ?? '';
          if (current !== expectedValue) throw new ConflictException('The source cell changed. Reload the page before moving it.');
        }

        const saved: OpportunityEstimateContact[] = [];
        for (const propertyId of ids) {
          const { recipientNames, ...values } = updates.get(propertyId)!;
          const current = currentByProperty.get(propertyId);
          const effectiveEmails = values.emails ?? current?.emails;
          const names = current?.recipientNames as Record<string, string> | undefined;
          const recipients = new Set((effectiveEmails ?? '').toLowerCase().split('\n').filter(Boolean));
          const previousEmails = new Set(current?.emails?.toLowerCase().split('\n').filter(Boolean));
          const sources = (current?.recipientSources ?? {}) as Record<string, string>;
          if (recipientNames && effectiveEmails == null) {
            const propertyContacts = await tx.propertyContact.findMany({ where: { propertyId }, select: { contact: { select: { email: true } } } });
            for (const { contact } of propertyContacts) if (contact.email) recipients.add(contact.email.trim().toLowerCase());
          }
          if (recipientNames && Object.keys(recipientNames).some(email => !recipients.has(email))) {
            throw new BadRequestException('A named email address is no longer assigned to that property.');
          }
          const data = {
            ...values,
            ...(values.emails !== undefined ? {
              recipientSources: Object.fromEntries([...recipients].map(email => [
                email,
                sources[email] ?? (previousEmails.has(email) ? null : profile?.source ?? 'ESTIMATE_EMAILS'),
              ]).filter(([, source]) => source !== null)),
            } : {}),
            ...(recipientNames || values.emails !== undefined ? {
              recipientNames: Object.fromEntries(Object.entries({ ...names, ...recipientNames })
                .filter(([email]) => recipients.has(email))),
            } : {}),
          };
          saved.push(await tx.opportunityEstimateContact.upsert({
            where: { propertyId },
            create: { propertyId, ...data },
            update: data,
          }));
          await tx.propertyChange.create({
            data: { propertyId, userId: user.id, userName: user.name, userEmail: user.email, fields: ['estimateApprovers'] },
          });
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
