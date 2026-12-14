import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Roles } from '../auth/auth.decorators';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { listPrivateUpdates, type PrivateUpdateKind } from './private-update-items';

class XimeUpdatesQuery {
  @IsOptional()
  @IsIn(['proposals', 'mismatches', 'history'])
  kind?: PrivateUpdateKind | 'history';

  @IsOptional()
  @IsIn(['pending', 'reviewed'])
  status: 'pending' | 'reviewed' = 'pending';

  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;
}

class XimeUpdateReview {
  @IsBoolean()
  reviewed!: boolean;
}

@Controller('opportunities/xime-updates')
@Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
export class OpportunityXimeUpdatesController {
  constructor(private readonly prisma: PrismaService) {}

  private isOwner(request: AuthenticatedRequest) {
    return request.appUser?.email.trim().toLowerCase() === 'technology@bluelifepools.com';
  }

  private requireOwner(request: AuthenticatedRequest) {
    if (!this.isOwner(request)) throw new ForbiddenException('This account cannot access Updates.');
  }

  @Get('access')
  @Header('Cache-Control', 'private, no-store')
  access(@Req() request: AuthenticatedRequest) {
    return { enabled: this.isOwner(request) };
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: AuthenticatedRequest, @Query() query: XimeUpdatesQuery) {
    this.requireOwner(request);
    if (query.kind && query.kind !== 'history') return listPrivateUpdates(this.prisma, query.kind, query);
    const search = query.search?.trim();
    const where: Prisma.OpportunityApproverChangeWhereInput = {
      reviewedAt: query.status === 'reviewed' ? { not: null } : null,
      ...(search ? {
        OR: ['propertyName', 'estimateNumber', 'previousEmails', 'newEmail', 'newName'].map(field => ({
          [field]: { contains: search, mode: 'insensitive' },
        })),
      } : {}),
    };
    const pageSize = 25;
    const [total, pending] = await Promise.all([
      this.prisma.opportunityApproverChange.count({ where }),
      this.prisma.opportunityApproverChange.count({ where: { reviewedAt: null } }),
    ]);
    const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)));
    const items = await this.prisma.opportunityApproverChange.findMany({
      where, skip: (page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true, opportunityId: true, propertyName: true, estimateNumber: true, previousEmails: true,
        newEmail: true, newName: true, reviewedAt: true, createdAt: true, opportunity: { select: { deletedAt: true } },
      },
    });
    return { items, total, page, pageSize, pending };
  }

  @Patch(':id/review')
  @HttpCode(204)
  async review(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: XimeUpdateReview) {
    this.requireOwner(request);
    await this.prisma.opportunityApproverChange.updateMany({
      where: { id, reviewedAt: body.reviewed ? null : { not: null } },
      data: { reviewedAt: body.reviewed ? new Date() : null },
    });
  }

  @Patch('review/:key')
  @HttpCode(204)
  async reviewCurrent(@Req() request: AuthenticatedRequest, @Param('key') key: string, @Body() body: XimeUpdateReview) {
    this.requireOwner(request);
    if (!/^(proposal|mismatch)-[a-f0-9]{64}$/.test(key)) throw new BadRequestException('Invalid update.');
    if (body.reviewed) {
      await this.prisma.privateUpdateReview.upsert({ where: { key }, create: { key }, update: {} });
    } else {
      await this.prisma.privateUpdateReview.deleteMany({ where: { key } });
    }
  }
}
