import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';

import { PropertiesService } from './properties.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { PropertyMonthlyFeeQueryDto, UpdatePropertyMonthlyFeeDto } from './dto/property-monthly-fee.dto';
import { CreateSalesActivityDto } from './dto/create-sales-activity.dto';
import { CreateProposalFollowUpDto } from './dto/create-proposal-follow-up.dto';
import { UpdateSalesActivityStatusDto } from './dto/update-sales-activity-status.dto';
import { UpdateSalesActivityDto } from './dto/update-sales-activity.dto';
import { CreateProposalEmailDraftDto } from './dto/create-proposal-email-draft.dto';
import { ProposalChemicalEstimateDto } from './dto/proposal-chemical-estimate.dto';
import { Roles } from '../auth/auth.decorators';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { PropertyRegistrationAlertsService } from './property-registration-alerts.service';

@Controller('properties')
@ApiTags('Properties')
@Roles('COMMERCIAL', 'CHEMICALS', 'HEALTH', 'REPORTS', 'QUALITY')
export class PropertiesController {
  constructor(
    private readonly propertiesService: PropertiesService,
    private readonly registrationAlerts: PropertyRegistrationAlertsService,
  ) {}

  @Get()
  findAll() {
    return this.propertiesService.findAll();
  }

  @Get('service-movements')
  @Roles('COMMERCIAL')
  @Header('Cache-Control', 'private, no-store')
  serviceMovements(@Query('month') month?: string) {
    return this.propertiesService.serviceMovements(month);
  }

  @Get('commercial-revenue-goal')
  @Roles('COMMERCIAL')
  @Header('Cache-Control', 'private, no-store')
  commercialRevenueGoal() {
    return this.propertiesService.commercialRevenueGoal();
  }

  @Get('deleted')
  @Roles('COMMERCIAL')
  findDeleted() {
    return this.propertiesService.findDeleted();
  }

  @Post('sharepoint-folders/match-existing')
  @Roles('COMMERCIAL')
  matchExistingSharePointFolders() {
    return this.propertiesService.matchExistingSharePointFolders();
  }

  @Get(':id/proposal-context')
  @Roles('COMMERCIAL')
  proposalContext(@Param('id') id: string) {
    return this.propertiesService.proposalContext(id);
  }

  @Get(':id/monthly-fee')
  @Roles('COMMERCIAL', 'CHEMICALS')
  @Header('Cache-Control', 'private, no-store')
  latestMonthlyFee(@Param('id', ParseUUIDPipe) id: string, @Query() query: PropertyMonthlyFeeQueryDto) {
    return this.propertiesService.latestMonthlyFee(id, query.month);
  }

  @Patch(':id/monthly-fee')
  @Roles('COMMERCIAL', 'CHEMICALS')
  updateMonthlyFee(@Param('id', ParseUUIDPipe) id: string, @Body() data: UpdatePropertyMonthlyFeeDto, @Req() request: AuthenticatedRequest) {
    return this.propertiesService.updateMonthlyFee(id, data, request.appUser!);
  }

  @Post(':id/proposal-chemical-estimate')
  @HttpCode(200)
  @Roles('COMMERCIAL')
  proposalChemicalEstimate(@Param('id') id: string, @Body() data: ProposalChemicalEstimateDto) {
    return this.propertiesService.proposalChemicalEstimate(id, data);
  }

  @Get('registration-alerts')
  @Roles('COMMERCIAL')
  @Header('Cache-Control', 'private, no-store')
  pendingRegistrations(@Req() request: AuthenticatedRequest) {
    return this.registrationAlerts.pending(request.appUser!.email);
  }

  @Patch('registration-alerts/:id/complete')
  @Roles('COMMERCIAL')
  @HttpCode(204)
  async completeRegistration(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Req() request: AuthenticatedRequest) {
    await this.registrationAlerts.complete(request.appUser!.email, id);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.propertiesService.findOne(id);
  }

  @Post()
  @Roles('COMMERCIAL')
  create(@Body() data: CreatePropertyDto, @Req() request: AuthenticatedRequest) {
    if (data.sku != null) this.requireSkuEditor(request);
    return this.propertiesService.create(data, request.appUser!.name);
  }

  @Patch(':id')
  @Roles('COMMERCIAL')
  update(@Param('id') id: string, @Body() data: UpdatePropertyDto, @Req() request: AuthenticatedRequest) {
    if (data.sku !== undefined) this.requireSkuEditor(request);
    return this.propertiesService.update(id, data, request.appUser!);
  }

  private requireSkuEditor(request: AuthenticatedRequest) {
    if (request.appUser?.email.trim().toLowerCase() !== 'technology@bluelifepools.com') {
      throw new ForbiddenException('Only the Technology account can edit property SKUs.');
    }
  }

  @Post(':id/sharepoint-folder')
  @Roles('COMMERCIAL')
  provisionSharePointFolder(@Param('id') id: string) {
    return this.propertiesService.provisionSharePointFolder(id);
  }

  @Post(':propertyId/water-bodies/:waterBodyId/photos')
  @Roles('COMMERCIAL')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024 },
    }),
  )
  uploadWaterBodyPhoto(
    @Param('propertyId') propertyId: string,
    @Param('waterBodyId') waterBodyId: string,
    @UploadedFile()
    file:
      | {
          buffer: Buffer;
          originalname: string;
          mimetype: string;
        }
      | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('An image file is required.');
    }
    if (!file.mimetype.startsWith('image/')) {
      throw new BadRequestException('Only image files are allowed.');
    }

    return this.propertiesService.uploadWaterBodyPhoto(
      propertyId,
      waterBodyId,
      file,
    );
  }

  @Post(':id/sales-activities')
  @Roles('COMMERCIAL')
  createSalesActivity(
    @Param('id') id: string,
    @Body() data: CreateSalesActivityDto,
  ) {
    return this.propertiesService.createSalesActivity(id, data);
  }

  @Post(':propertyId/sales-activities/:activityId/email-draft')
  @Roles('COMMERCIAL')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['recipientEmail', 'subject', 'body', 'file'],
      properties: {
        recipientEmail: { type: 'string', format: 'email' },
        subject: { type: 'string' },
        body: { type: 'string' },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  createProposalEmailDraft(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
    @Body() data: CreateProposalEmailDraftDto,
    @UploadedFile()
    file:
      | {
          buffer: Buffer;
          originalname: string;
          mimetype: string;
        }
      | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('A proposal PDF is required.');
    }
    if (file.mimetype !== 'application/pdf') {
      throw new BadRequestException('Only PDF proposal files are allowed.');
    }

    return this.propertiesService.createProposalEmailDraft(
      propertyId,
      activityId,
      data,
      file,
    );
  }

  @Post(':propertyId/sales-activities/:activityId/pdf')
  @Roles('COMMERCIAL')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  storeProposalPdf(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
    @UploadedFile()
    file:
      | {
          buffer: Buffer;
          originalname: string;
          mimetype: string;
        }
      | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('A proposal PDF is required.');
    }
    if (file.mimetype !== 'application/pdf') {
      throw new BadRequestException('Only PDF proposal files are allowed.');
    }

    return this.propertiesService.storeProposalPdf(
      propertyId,
      activityId,
      file,
    );
  }

  @Patch(':propertyId/sales-activities/:activityId/status')
  @Roles('COMMERCIAL')
  updateSalesActivityStatus(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
    @Body() data: UpdateSalesActivityStatusDto,
  ) {
    return this.propertiesService.updateSalesActivityStatus(
      propertyId,
      activityId,
      data.status,
    );
  }

  @Post(':propertyId/sales-activities/:activityId/follow-ups')
  @Roles('COMMERCIAL')
  createProposalFollowUp(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
    @Body() data: CreateProposalFollowUpDto,
  ) {
    return this.propertiesService.createProposalFollowUp(
      propertyId,
      activityId,
      data,
    );
  }

  @Patch(':propertyId/sales-activities/:activityId')
  @Roles('COMMERCIAL')
  updateSalesActivity(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
    @Body() data: UpdateSalesActivityDto,
  ) {
    return this.propertiesService.updateSalesActivity(
      propertyId,
      activityId,
      data,
    );
  }

  @Delete(':propertyId/sales-activities/:activityId')
  @Roles('COMMERCIAL')
  deleteSalesActivity(
    @Param('propertyId') propertyId: string,
    @Param('activityId') activityId: string,
  ) {
    return this.propertiesService.deleteSalesActivity(propertyId, activityId);
  }

  @Delete(':id')
  @Roles('COMMERCIAL')
  remove(@Param('id') id: string) {
    return this.propertiesService.remove(id);
  }

  @Patch(':id/restore')
  @Roles('COMMERCIAL')
  restore(@Param('id') id: string) {
    return this.propertiesService.restore(id);
  }

  @Delete(':id/permanent')
  @Roles('COMMERCIAL')
  removePermanently(@Param('id') id: string) {
    return this.propertiesService.removePermanently(id);
  }
}
