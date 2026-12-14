import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.service';
import { AutomationOpportunityDto, OpportunityInputDto, OpportunityQueryDto, RecordedInvoiceQueryDto, RecordOpportunityInvoiceDto, recordedInvoiceFields, UpdateOpportunityDto, UpdateRecordedInvoiceDto } from './opportunities.dto';
import { elapsedCalendarDays, buildPropertyMatches, canonicalContractorName, contractorKey, dateValue, normalizeOpportunity, opportunityFields, opportunityTechnicians, opportunityTechnicianSeparator, parseOpportunityCsv, propertyKey } from './opportunity-data';
import { approvedOpportunityStatuses, buildApprovedOpportunityMap } from './opportunity-map';
import { opportunitySubcategoryLinks, opportunitySubcategorySelect } from './opportunity-taxonomy';
import { opportunityApprover, syncOpportunityApprover } from './opportunity-approver';

const select = { id: true, propertyId: true, propertyName: true, linkedPropertyName: true, estimateNumber: true, estimateAmount: true, status: true, categories: true, subcategories: { select: opportunitySubcategorySelect, orderBy: [{ category: { nameKey: 'asc' } }, { nameKey: 'asc' }] }, contractor: true, name: true, creationDate: true, requestedBy: true, approvalDate: true, approvedBy: true, purchaseOrder: true, estimatedRepairDate: true, inSkimmer: true, assignedTechnician: true, actualRepairDate: true, invoiceNumber: true, invoiceAmount: true, invoiceDate: true, invoiceTime: true, source: true, sourceMailbox: true, receivedAt: true, updatedAt: true } satisfies Prisma.OpportunitySelect;
const missing = '__NOT_RECORDED__';
const readyForInvoice = {
  deletedAt: null,
  status: { equals: 'Repair Done', mode: 'insensitive' },
  OR: [{ invoiceNumber: null }, { invoiceNumber: '' }],
  invoiceAmount: null,
  invoiceDate: null,
} satisfies Prisma.OpportunityWhereInput;
const hasRecordedInvoice = {
  deletedAt: null,
  OR: recordedInvoiceFields.map(field => ({ [field]: { not: null } })),
} satisfies Prisma.OpportunityWhereInput;
const recordedInvoiceSelect = {
  id: true, propertyName: true, estimateNumber: true, name: true, status: true,
  creationDate: true, approvalDate: true, actualRepairDate: true, assignedTechnician: true, estimateAmount: true,
  invoiceNumber: true, invoiceAmount: true, invoiceDate: true,
} satisfies Prisma.OpportunitySelect;
const recordedInvoiceOrder = [{ invoiceDate: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }] satisfies Prisma.OpportunityOrderByWithRelationInput[];
function recordedInvoiceWhere(search?: string): Prisma.OpportunityWhereInput {
  const term = search?.trim();
  return {
    ...hasRecordedInvoice,
    ...(term ? { AND: [{ OR: ['propertyName', 'estimateNumber', 'invoiceNumber'].map(field => ({ [field]: { contains: term, mode: 'insensitive' } })) }] } : {}),
  };
}
const filterText = (value?: string) => value === missing ? null : value;
const hasInvoiceDetails = (item: Partial<Record<typeof recordedInvoiceFields[number], unknown>>) =>
  recordedInvoiceFields.some(field => item[field] != null && item[field] !== '');
type OpportunityEditAction = 'CREATE' | 'UPDATE' | 'RECORD_INVOICE' | 'UPDATE_INVOICE' | 'ARCHIVE';
const withOpportunityDurations = <T extends { creationDate: Date | null; approvalDate: Date | null; actualRepairDate: Date | null; invoiceDate: Date | null }>(item: T) => ({
  ...item,
  approvalTime: elapsedCalendarDays(item.creationDate, item.approvalDate),
  repairTime: elapsedCalendarDays(item.approvalDate, item.actualRepairDate),
  invoiceTime: elapsedCalendarDays(item.actualRepairDate, item.invoiceDate),
});
const csvLabels = ['Property', 'Linked property', 'Estimate number', 'Estimate amount', 'Status', 'Categories', 'Contractor', 'Opportunity name', 'Created / received date', 'Requested by', 'Approval date', 'Approved by', 'Estimated repair date', 'Skimmer', 'Assigned technician', 'Actual repair date', 'Invoice number', 'Invoice amount', 'Invoice date', 'Time to approve', 'Time to repair', 'Time to invoice', 'PO'];

@Injectable()
export class OpportunitiesService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}
  private async saveWithEditor<T extends { id: string }>(userId: string, action: OpportunityEditAction, save: (tx: Prisma.TransactionClient) => Promise<T>, syncApprover = false) {
    const write = async (tx: Prisma.TransactionClient) => {
      const saved = await save(tx);
      await tx.opportunityEdit.create({ data: { opportunityId: saved.id, userId, action } });
      return saved;
    };
    if (!syncApprover) return this.prisma.$transaction(write);
    try {
      return await this.prisma.$transaction(write, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('This opportunity or its estimate contacts were updated elsewhere. Refresh before trying again.');
      }
      throw error;
    }
  }
  private normalize(input: OpportunityInputDto | UpdateOpportunityDto) {
    try { return normalizeOpportunity(input); } catch (error) { throw new BadRequestException((error as Error).message); }
  }
  private where(query: OpportunityQueryDto, withStatus = true): Prisma.OpportunityWhereInput {
    const where: Prisma.OpportunityWhereInput = { deletedAt: null };
    if (query.search?.trim()) where.OR = ['propertyName', 'linkedPropertyName', 'estimateNumber', 'name', 'invoiceNumber', 'assignedTechnician', 'contractor'].map((field) => ({ [field]: { contains: query.search!.trim(), mode: 'insensitive' } }));
    if (withStatus && query.status) where.status = filterText(query.status);
    if (query.property?.trim()) {
      const name = { equals: query.property.trim(), mode: 'insensitive' as const };
      where.AND = [{ OR: [{ propertyName: name }, { linkedPropertyName: name }, { property: { is: { name } } }] }];
    }
    if (query.category) {
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), {
        OR: [{ categories: { has: query.category } }, { subcategories: { some: { category: { name: query.category } } } }],
      }];
    }
    if (query.contractor) where.contractor = query.contractor === missing ? null : canonicalContractorName(query.contractor);
    if (query.technician === missing) where.assignedTechnician = null;
    else if (query.technician?.trim()) {
      const technician = query.technician.trim();
      const pattern = technician.replace(/[\\%_]/g, '\\$&');
      const separator = opportunityTechnicianSeparator;
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), {
        OR: [
          { assignedTechnician: { equals: pattern, mode: 'insensitive' } },
          { assignedTechnician: { startsWith: `${pattern}${separator}`, mode: 'insensitive' } },
          { assignedTechnician: { contains: `${separator}${pattern}${separator}`, mode: 'insensitive' } },
          { assignedTechnician: { endsWith: `${separator}${pattern}`, mode: 'insensitive' } },
        ],
      }];
    }
    try {
      if (query.from || query.to) {
        const from = dateValue(query.from), to = dateValue(query.to);
        if (from && to && from > to) throw new Error('From must be on or before To.');
        where.creationDate = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
      }
    } catch (error) { throw new BadRequestException((error as Error).message); }
    return where;
  }
  private order(query: OpportunityQueryDto): Prisma.OpportunityOrderByWithRelationInput[] {
    const field = query.sort || 'creationDate', direction = query.direction || 'desc';
    return [{ [field]: ['propertyName'].includes(field) ? direction : { sort: direction, nulls: 'last' } }, { id: 'asc' }];
  }
  async list(query: OpportunityQueryDto) {
    const where = this.where(query), baseWhere = this.where(query, false), limit = query.limit || 25;
    const total = await this.prisma.opportunity.count({ where });
    const page = Math.min(query.page || 1, Math.max(1, Math.ceil(total / limit)));
    const [items, counts, options, catalogContractors, catalogCategories] = await Promise.all([
      this.prisma.opportunity.findMany({ where, select, orderBy: this.order(query), skip: (page - 1) * limit, take: limit }),
      this.prisma.opportunity.groupBy({ by: ['status'], where: baseWhere, _count: { _all: true } }),
      this.prisma.opportunity.findMany({ where: { deletedAt: null }, select: { status: true, propertyName: true, categories: true, contractor: true, assignedTechnician: true } }),
      this.prisma.opportunityContractor.findMany({ select: { name: true } }),
      this.prisma.opportunityCategory.findMany({ where: { subcategories: { some: { opportunities: { some: { deletedAt: null } } } } }, select: { name: true } }),
    ]);
    const values = (field: 'status' | 'propertyName' | 'contractor') => [...new Set(options.map((row) => row[field]).filter((value): value is string => value !== null))].sort((a, b) => a.localeCompare(b));
    const count = (status: string) => counts.filter((row) => row.status?.toLowerCase() === status).reduce((sum, row) => sum + row._count._all, 0);
    const categories = [...new Set([...options.flatMap(row => row.categories), ...catalogCategories.map(category => category.name)])].sort();
    const contractors = values('contractor');
    const technicians = [...new Set(options.flatMap(row => opportunityTechnicians(row.assignedTechnician)))].sort((a, b) => a.localeCompare(b));
    const contractorOptions = new Map<string, string>();
    for (const rawName of [...catalogContractors.map(entry => entry.name), ...contractors]) {
      const name = canonicalContractorName(rawName);
      const key = contractorKey(name);
      if (key && !contractorOptions.has(key)) contractorOptions.set(key, name);
    }
    return { items: items.map(withOpportunityDurations), total, page, limit, stats: { all: counts.reduce((sum, row) => sum + row._count._all, 0), pending: count('pending'), accepted: count('accepted'), converted: count('converted') }, facets: { statuses: values('status'), properties: values('propertyName'), categories, contractors, contractorOptions: [...contractorOptions.values()].sort((a, b) => a.localeCompare(b)), technicians, hasUnspecifiedStatus: options.some((row) => row.status === null) } };
  }
  addContractor(value: string) {
    const name = canonicalContractorName(value.trim().replace(/\s+/g, ' '));
    if (!name) throw new BadRequestException('Enter a contractor name.');
    const nameKey = contractorKey(name);
    return this.prisma.opportunityContractor.upsert({
      where: { nameKey }, create: { nameKey, name }, update: { nameKey }, select: { name: true },
    });
  }
  categoryCatalog() {
    return this.prisma.opportunityCategory.findMany({
      select: { id: true, name: true, subcategories: { select: { id: true, name: true }, orderBy: { nameKey: 'asc' } } },
      orderBy: { nameKey: 'asc' },
    });
  }
  async addCategory(name: string) {
    const nameKey = propertyKey(name);
    if (!nameKey) throw new BadRequestException('Enter a category name.');
    try {
      return await this.prisma.opportunityCategory.create({ data: { name: name.trim(), nameKey }, select: { id: true, name: true } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A category with this name already exists.');
      throw error;
    }
  }
  async addSubcategory(categoryId: string, name: string) {
    const nameKey = propertyKey(name);
    if (!nameKey) throw new BadRequestException('Enter a subcategory name.');
    try {
      return await this.prisma.opportunitySubcategory.create({ data: { name: name.trim(), nameKey, category: { connect: { id: categoryId } } }, select: opportunitySubcategorySelect });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('This category already has a subcategory with that name.');
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException('Category not found.');
      throw error;
    }
  }
  async detail(id: string) {
    const item = await this.prisma.opportunity.findFirst({ where: { id, deletedAt: null }, select });
    if (!item) throw new NotFoundException('Opportunity not found.');
    return withOpportunityDurations(item);
  }
  async comments(id: string) {
    await this.detail(id);
    return this.prisma.opportunityComment.findMany({ where: { opportunityId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, authorName: true, body: true, createdAt: true } });
  }
  async addComment(id: string, body: string, user: AuthenticatedUser) {
    await this.detail(id);
    const text = body.trim();
    if (!text) throw new BadRequestException('Write a comment before saving.');
    return this.prisma.opportunityComment.create({ data: { opportunityId: id, authorId: user.id, authorName: user.name, body: text }, select: { id: true, authorName: true, body: true, createdAt: true } });
  }
  async estimateRevisions(userId: string) {
    const where = { revisedDescription: { not: null }, opportunity: { is: { deletedAt: null } } } satisfies Prisma.OpportunityEmailReceiptWhereInput;
    const unread = { ...where, revisionReads: { none: { userId } } };
    const [rows, unreadCount] = await Promise.all([
      this.prisma.opportunityEmailReceipt.findMany({
        where, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: 30,
        select: { id: true, estimateNumber: true, receivedAt: true, revisedDescription: true, opportunity: { select: { id: true, propertyName: true } }, revisionReads: { where: { userId }, select: { userId: true } } },
      }),
      this.prisma.opportunityEmailReceipt.count({ where: unread }),
    ]);
    return {
      unreadCount,
      items: rows.flatMap(row => row.opportunity && row.revisedDescription ? [{
        id: row.id, opportunityId: row.opportunity.id, propertyName: row.opportunity.propertyName,
        estimateNumber: row.estimateNumber, receivedAt: row.receivedAt, description: row.revisedDescription, unread: row.revisionReads.length === 0,
      }] : []),
    };
  }
  async markEstimateRevisionsRead(userId: string, receiptId?: string) {
    const rows = await this.prisma.opportunityEmailReceipt.findMany({
      where: { ...(receiptId ? { id: receiptId } : {}), revisedDescription: { not: null }, opportunity: { is: { deletedAt: null } }, revisionReads: { none: { userId } } },
      select: { id: true },
    });
    if (rows.length) await this.prisma.opportunityEstimateRevisionRead.createMany({ data: rows.map(row => ({ receiptId: row.id, userId })), skipDuplicates: true });
    return { markedRead: rows.length };
  }
  pendingInvoices() {
    return this.prisma.opportunity.findMany({
      where: readyForInvoice,
      select: { ...recordedInvoiceSelect, purchaseOrder: true },
      orderBy: [{ actualRepairDate: { sort: 'asc', nulls: 'last' } }, { creationDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    });
  }
  async recordedInvoices(query: RecordedInvoiceQueryDto) {
    const where = recordedInvoiceWhere(query.search);
    const total = await this.prisma.opportunity.count({ where });
    const limit = query.limit || 25;
    const page = Math.min(query.page || 1, Math.max(1, Math.ceil(total / limit)));
    const items = await this.prisma.opportunity.findMany({
      where, skip: (page - 1) * limit, take: limit,
      select: recordedInvoiceSelect,
      orderBy: recordedInvoiceOrder,
    });
    return { items, total, page, limit };
  }
  recordedInvoicesForExport(search?: string) {
    return this.prisma.opportunity.findMany({
      where: recordedInvoiceWhere(search), select: recordedInvoiceSelect, orderBy: recordedInvoiceOrder,
    });
  }
  async updateRecordedInvoice(id: string, input: UpdateRecordedInvoiceDto, userId: string) {
    const previous = await this.prisma.opportunity.findFirst({
      where: { id, ...hasRecordedInvoice },
      select: { ...recordedInvoiceSelect, updatedAt: true },
    });
    if (!previous) throw new NotFoundException('Recorded invoice not found.');
    const data = this.normalize(input);
    if (!hasInvoiceDetails({ ...previous, ...data })) {
      throw new BadRequestException('Keep at least one invoice field filled in.');
    }
    if (typeof data.propertyName === 'string') {
      data.linkedPropertyName = data.propertyName;
      data.propertyId = await this.matchProperty(data);
    }
    try {
      return await this.saveWithEditor(userId, 'UPDATE_INVOICE', tx => tx.opportunity.update({
        where: { id, deletedAt: null, updatedAt: previous.updatedAt },
        data: { ...data, status: 'Converted' } as Prisma.OpportunityUncheckedUpdateInput,
        select: recordedInvoiceSelect,
      }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('This invoice was updated elsewhere. Cancel the edit and refresh before trying again.');
      }
      throw error;
    }
  }
  async recordInvoice(id: string, input: RecordOpportunityInvoiceDto, userId: string) {
    const data = this.normalize(input) as Prisma.OpportunityUpdateManyMutationInput;
    return this.saveWithEditor(userId, 'RECORD_INVOICE', async tx => {
      const result = await tx.opportunity.updateMany({
        where: { id, ...readyForInvoice },
        data: { ...data, status: 'Converted' },
      });
      if (!result.count) throw new ConflictException('This opportunity is no longer ready to invoice. Refresh the list.');
      return { id };
    });
  }
  async approvedMap(query: OpportunityQueryDto) {
    const rows = await this.prisma.opportunity.findMany({
      where: { AND: [this.where(query), { OR: approvedOpportunityStatuses.map(status => ({ status: { equals: status, mode: 'insensitive' as const } })) }] },
      select: { id: true, propertyId: true, propertyName: true, linkedPropertyName: true, estimateNumber: true, estimateAmount: true, status: true, name: true, creationDate: true, approvalDate: true, property: { select: { id: true, name: true, addressLine1: true, city: true, state: true, zipCode: true, formattedAddress: true, latitude: true, longitude: true, deletedAt: true } } },
      orderBy: [{ propertyName: 'asc' }, { creationDate: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    });
    return buildApprovedOpportunityMap(rows);
  }
  private async matchProperty(data: Record<string, unknown>) {
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
    return buildPropertyMatches(properties)([data.propertyName as string, data.linkedPropertyName as string]);
  }
  async create(input: OpportunityInputDto, userId: string) {
    const data = this.normalize(input);
    const approver = opportunityApprover(data.approvedBy);
    if (approver) data.approvedBy = approver.email;
    const subcategories = input.subcategoryIds ? { connect: await opportunitySubcategoryLinks(this.prisma, input.subcategoryIds) } : undefined;
    const propertyId = await this.matchProperty(data);
    const created = await this.saveWithEditor(userId, 'CREATE', async tx => {
      const saved = await tx.opportunity.create({
        data: { ...data, propertyId, subcategories } as Prisma.OpportunityUncheckedCreateInput, select,
      });
      if (approver) await syncOpportunityApprover(tx, saved, approver);
      return saved;
    }, Boolean(approver && propertyId));
    return withOpportunityDurations(created);
  }
  async update(id: string, input: UpdateOpportunityDto, userId: string) {
    const previous = await this.detail(id), data = this.normalize(input);
    if (hasInvoiceDetails(previous) && !hasInvoiceDetails({ ...previous, ...data })) {
      throw new BadRequestException('Keep at least one invoice field filled in.');
    }
    const propertyChanged = 'propertyName' in data || 'linkedPropertyName' in data;
    const approverChanged = 'approvedBy' in data;
    const approver = opportunityApprover(approverChanged ? data.approvedBy : propertyChanged ? previous.approvedBy : null);
    if (approver && approverChanged) data.approvedBy = approver.email;
    if (propertyChanged || (approver && !previous.propertyId)) data.propertyId = await this.matchProperty({ ...previous, ...data });
    const nextPropertyId = 'propertyId' in data ? data.propertyId : previous.propertyId;
    if (input.subcategoryIds) data.subcategories = { set: await opportunitySubcategoryLinks(this.prisma, input.subcategoryIds) };
    try {
      const updated = await this.saveWithEditor(userId, 'UPDATE', async tx => {
        const saved = await tx.opportunity.update({
          where: { id, deletedAt: null, updatedAt: previous.updatedAt },
          data: data as Prisma.OpportunityUncheckedUpdateInput, select,
        });
        if (approver && (approverChanged || saved.propertyId !== previous.propertyId)) {
          await syncOpportunityApprover(tx, saved, approver);
        }
        return saved;
      }, Boolean(approver && nextPropertyId));
      return withOpportunityDurations(updated);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('This opportunity was updated elsewhere. Refresh before trying again.');
      }
      throw error;
    }
  }
  async remove(id: string, userId: string) {
    await this.detail(id);
    return this.saveWithEditor(userId, 'ARCHIVE', tx => tx.opportunity.update({
      where: { id, deletedAt: null }, data: { deletedAt: new Date() }, select: { id: true },
    }));
  }
  async importCsv(buffer: Buffer, fileName: string) {
    let rows: ReturnType<typeof parseOpportunityCsv>;
    try { rows = parseOpportunityCsv(buffer, fileName); } catch (error) { throw new BadRequestException((error as Error).message); }
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }), match = buildPropertyMatches(properties);
    const data = rows.map((row) => ({ ...row, propertyId: match([row.propertyName as string, row.linkedPropertyName as string]) })) as Prisma.OpportunityCreateManyInput[];
    const hasApproverEmails = data.some(row => row.propertyId && opportunityApprover(row.approvedBy));
    const inserted = await this.prisma.$transaction(async (tx) => {
      let created = 0;
      const latestApprovers = new Map<string, { opportunity: Parameters<typeof syncOpportunityApprover>[1]; approver: NonNullable<ReturnType<typeof opportunityApprover>> }>();
      for (let index = 0; index < data.length; index += 200) {
        const batch = data.slice(index, index + 200);
        if (!batch.some(row => row.propertyId && opportunityApprover(row.approvedBy))) {
          created += (await tx.opportunity.createMany({ data: batch, skipDuplicates: true })).count;
          continue;
        }
        const imported = await tx.opportunity.createManyAndReturn({
          data: batch,
          skipDuplicates: true,
          select: { id: true, propertyId: true, estimateNumber: true, sourceRecordId: true },
        });
        created += imported.length;
        const importedBySource = new Map(imported.map(row => [row.sourceRecordId, row]));
        for (const row of batch) {
          const opportunity = row.sourceRecordId ? importedBySource.get(row.sourceRecordId) : undefined;
          if (!opportunity?.propertyId) continue;
          const approver = opportunityApprover(row.approvedBy);
          if (approver) latestApprovers.set(opportunity.propertyId, { opportunity, approver });
        }
      }
      for (const { opportunity, approver } of latestApprovers.values()) await syncOpportunityApprover(tx, opportunity, approver);
      return created;
    }, { timeout: 60000, ...(hasApproverEmails ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : {}) });
    return { rows: rows.length, inserted, skipped: rows.length - inserted, matchedProperties: data.filter((row) => row.propertyId).length, fileName };
  }
  async exportCsv(query: OpportunityQueryDto) {
    const items = await this.prisma.opportunity.findMany({ where: this.where(query), select, orderBy: this.order(query) });
    const csvCell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows = items.map(withOpportunityDurations).map((item) => opportunityFields.map((field) => { const value = field === 'categories' ? [...new Set([...item.categories, ...item.subcategories.map(entry => entry.category.name)])] : item[field]; return value instanceof Date ? value.toISOString().slice(0, 10) : Array.isArray(value) ? value.join(',') : typeof value === 'boolean' ? value ? 'True' : 'False' : value; }));
    return '\uFEFF' + [csvLabels, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  }
  async integrationStatus() {
    const last = await this.prisma.opportunity.findFirst({ where: { source: 'POWER_AUTOMATE', deletedAt: null }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } });
    return { configured: Boolean(this.config.get<string>('OPPORTUNITIES_INGEST_KEY')?.trim()), mailbox: 'ximena.velosa@bluelifepools.com', lastReceivedAt: last?.receivedAt || null };
  }
  async ingest(input: AutomationOpportunityDto, key?: string) {
    const expected = this.config.get<string>('OPPORTUNITIES_INGEST_KEY')?.trim();
    if (!expected) throw new ServiceUnavailableException('Automatic intake is not configured.');
    const hash = (value: string) => createHash('sha256').update(value).digest();
    if (!key || !timingSafeEqual(hash(key), hash(expected))) throw new UnauthorizedException('Invalid intake credentials.');
    if (input.mailbox.trim().toLowerCase() !== 'ximena.velosa@bluelifepools.com') throw new BadRequestException('The mailbox is not configured for this intake.');
    if (!input.estimateNumber?.trim()) throw new BadRequestException('Estimate number is required for automatic intake.');
    if (!input.externalId.trim()) throw new BadRequestException('External record ID is required for automatic intake.');
    const { externalId, mailbox, receivedAt, ...fields } = input;
    const parts = new Intl.DateTimeFormat('en', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(receivedAt));
    const day = ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type)!.value).join('-');
    const data = this.normalize({ ...fields, creationDate: day });
    const approver = opportunityApprover(data.approvedBy);
    if (approver) data.approvedBy = approver.email;
    const identity = { source: 'POWER_AUTOMATE', sourceRecordId: externalId.trim() };
    const existing = await this.prisma.opportunity.findUnique({ where: { source_sourceRecordId: identity } });
    if (existing?.deletedAt) return { id: existing.id, skipped: true };
    const common = { ...data, propertyId: await this.matchProperty(data), sourceMailbox: mailbox.toLowerCase(), receivedAt: new Date(receivedAt) };
    const write = (db: Prisma.TransactionClient) => db.opportunity.upsert({
      where: { source_sourceRecordId: identity },
      create: { ...common, ...identity, status: data.status ?? 'Pending' } as Prisma.OpportunityUncheckedCreateInput,
      update: common as Prisma.OpportunityUncheckedUpdateInput,
      select,
    });
    const item = approver && common.propertyId ? await this.prisma.$transaction(async tx => {
      const saved = await write(tx);
      await syncOpportunityApprover(tx, saved, approver);
      return saved;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }) : await write(this.prisma);
    return withOpportunityDurations(item);
  }
}
