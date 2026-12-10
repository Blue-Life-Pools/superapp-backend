import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Public, Roles } from '../auth/auth.decorators';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { OpportunitiesService } from './opportunities.service';
import { OpportunitiesMailService } from './opportunities-mail.service';
import { OpportunitiesMailEventsService } from './opportunities-mail-events.service';
import { AutomationOpportunityDto, LinkOpportunityEmailDto, OpportunityCategoryNameDto, OpportunityCommentDto, OpportunityContractorNameDto, OpportunityInputDto, OpportunityMailSettingsDto, OpportunityQueryDto, RecordedInvoiceQueryDto, RecordOpportunityInvoiceDto, UpdateOpportunityDto, UpdateOpportunityStatusDto, UpdateOpportunityWorkDto, UpdateRecordedInvoiceDto } from './opportunities.dto';

@Controller('opportunities')
@Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
export class OpportunitiesController {
  constructor(private readonly opportunities: OpportunitiesService, private readonly mail: OpportunitiesMailService, private readonly events: OpportunitiesMailEventsService) {}
  @Get() list(@Query() query: OpportunityQueryDto) { return this.opportunities.list(query); }
  @Get('estimate-revisions')
  estimateRevisions(@Req() request: AuthenticatedRequest) { return this.opportunities.estimateRevisions(request.appUser!.id); }
  @Patch('estimate-revisions/read')
  markAllEstimateRevisionsRead(@Req() request: AuthenticatedRequest) { return this.opportunities.markEstimateRevisionsRead(request.appUser!.id); }
  @Patch('estimate-revisions/:id/read')
  markEstimateRevisionRead(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Req() request: AuthenticatedRequest) {
    return this.opportunities.markEstimateRevisionsRead(request.appUser!.id, id);
  }
  @Post('contractor-options') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
  addContractor(@Body() body: OpportunityContractorNameDto) { return this.opportunities.addContractor(body.name); }
  @Get('category-catalog') categoryCatalog() { return this.opportunities.categoryCatalog(); }
  @Post('category-catalog') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') addCategory(@Body() body: OpportunityCategoryNameDto) { return this.opportunities.addCategory(body.name); }
  @Post('category-catalog/:categoryId/subcategories') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
  addSubcategory(@Param('categoryId', new ParseUUIDPipe({ version: '4' })) categoryId: string, @Body() body: OpportunityCategoryNameDto) {
    return this.opportunities.addSubcategory(categoryId, body.name);
  }
  @Get('integration') integration() { return this.mail.status(); }
  @Get('approved-map') approvedMap(@Query() query: OpportunityQueryDto) { return this.opportunities.approvedMap(query); }
  @Get('pending-invoices') @Roles('COMMERCIAL', 'REPORTS', 'CHEMICALS', 'HEALTH') pendingInvoices() { return this.opportunities.pendingInvoices(); }
  @Get('recorded-invoices') @Roles('COMMERCIAL', 'REPORTS', 'CHEMICALS', 'HEALTH')
  recordedInvoices(@Query() query: RecordedInvoiceQueryDto) { return this.opportunities.recordedInvoices(query); }
  @Get('recorded-invoices/export') @Roles('COMMERCIAL', 'REPORTS', 'CHEMICALS', 'HEALTH')
  exportRecordedInvoices(@Query() query: RecordedInvoiceQueryDto) {
    return this.opportunities.recordedInvoicesForExport(query.search);
  }
  @Patch('mail') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') mailSettings(@Body() body: OpportunityMailSettingsDto) { return this.events.setEnabled(body.enabled); }
  @Post('mail/sync') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') mailSync() { return this.mail.sync(); }
  @Get('mail/review') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') mailReview() { return this.mail.reviewMessages(); }
  @Post('mail/review/:id/link') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') linkMailReview(@Param('id') id: string, @Body() body: LinkOpportunityEmailDto) { return this.mail.linkReview(id, body.opportunityId); }
  @Post('mail/review/:id') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') resolveMailReview(@Param('id') id: string, @Body() body: OpportunityInputDto) { return this.mail.resolveReview(id, body); }
  @Get('export') async export(@Query() query: OpportunityQueryDto, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Content-Type', 'text/csv; charset=utf-8'); response.setHeader('Content-Disposition', 'attachment; filename="opportunities.csv"');
    return this.opportunities.exportCsv(query);
  }
  @Post('import') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 3 * 1024 * 1024 } }))
  import(@UploadedFile() file?: { buffer: Buffer; originalname: string }) {
    if (!file || !file.originalname.toLowerCase().endsWith('.csv')) throw new BadRequestException('Choose a CSV file.');
    return this.opportunities.importCsv(file.buffer, file.originalname);
  }
  @Post('automation') @Public() automation(@Body() body: AutomationOpportunityDto, @Headers('x-opportunities-key') key?: string) { return this.opportunities.ingest(body, key); }
  @Get(':id') detail(@Param('id') id: string) { return this.opportunities.detail(id); }
  @Get(':id/comments') comments(@Param('id') id: string) { return this.opportunities.comments(id); }
  @Post(':id/comments') addComment(@Param('id') id: string, @Body() body: OpportunityCommentDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.addComment(id, body.body, request.appUser!);
  }
  @Post() @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') create(@Body() body: OpportunityInputDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.create(body, request.appUser!.id);
  }
  @Patch(':id/invoice') @Roles('COMMERCIAL', 'REPORTS', 'CHEMICALS', 'HEALTH')
  recordInvoice(@Param('id') id: string, @Body() body: RecordOpportunityInvoiceDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.recordInvoice(id, body, request.appUser!.id);
  }
  @Patch(':id/recorded-invoice') @Roles('COMMERCIAL', 'REPORTS', 'CHEMICALS', 'HEALTH')
  updateRecordedInvoice(@Param('id') id: string, @Body() body: UpdateRecordedInvoiceDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.updateRecordedInvoice(id, body, request.appUser!.id);
  }
  @Patch(':id/status') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH')
  updateStatus(@Param('id') id: string, @Body() body: UpdateOpportunityStatusDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.update(id, { status: body.status }, request.appUser!.id);
  }
  @Patch(':id/work') @Roles('REPORTS', 'HEALTH')
  updateWork(@Param('id') id: string, @Body() body: UpdateOpportunityWorkDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.update(id, body, request.appUser!.id);
  }
  @Patch(':id') @Roles('COMMERCIAL', 'REPORTS', 'HEALTH') update(@Param('id') id: string, @Body() body: UpdateOpportunityDto, @Req() request: AuthenticatedRequest) {
    return this.opportunities.update(id, body, request.appUser!.id);
  }
  @Delete(':id') @Roles('REPORTS', 'HEALTH', 'SUPER_ADMIN') remove(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.opportunities.remove(id, request.appUser!.id);
  }
}
