import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { OpportunitiesController } from './opportunities.controller';
import { OpportunitiesService } from './opportunities.service';
import { OpportunitiesMailService } from './opportunities-mail.service';
import { OpportunitiesMailEventsService } from './opportunities-mail-events.service';

describe('Opportunities HTTP scope and intake', () => {
  let app: INestApplication, prisma: any;
  beforeAll(async () => {
    prisma = { opportunity: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ id: 'existing', propertyName: 'Property' }), findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'new' }), update: jest.fn().mockResolvedValue({ id: 'existing' }), upsert: jest.fn().mockResolvedValue({ id: 'intake' }) }, property: { findMany: jest.fn().mockResolvedValue([]) } };
    prisma.opportunity.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    prisma.opportunity.createMany = jest.fn().mockResolvedValue({ count: 1 });
    prisma.opportunityEdit = { create: jest.fn().mockResolvedValue({}) };
    prisma.$transaction = jest.fn(async callback => callback(prisma));
    prisma.opportunityCategory = { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() };
    prisma.opportunityContractor = { findMany: jest.fn().mockResolvedValue([{ name: 'Humberto/ Motors' }]), upsert: jest.fn().mockResolvedValue({ name: 'Humberto/ Motors' }) };
    prisma.opportunitySubcategory = { count: jest.fn(), create: jest.fn() };
    const module = await Test.createTestingModule({ controllers: [OpportunitiesController], providers: [OpportunitiesService, { provide: OpportunitiesMailEventsService, useValue: { setEnabled: async () => ({ enabled: true }) } }, { provide: OpportunitiesMailService, useValue: { status: async () => ({ provider: 'Microsoft 365', configured: true }), sync: async () => ({ created: 0 }), reviewMessages: async () => [], linkReview: async () => ({ id: 'linked' }), resolveReview: async () => ({ id: 'reviewed' }) } }, { provide: PrismaService, useValue: prisma }, { provide: ConfigService, useValue: { get: () => 'test-intake-key' } }, { provide: AuthService, useValue: { session: async (header?: string) => { const role = header?.replace('Bearer ', ''); if (!role) throw new UnauthorizedException(); return { id: role, role }; } } }, { provide: APP_GUARD, useClass: AuthGuard }] }).compile();
    app = module.createNestApplication(); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init();
  });
  afterAll(async () => app.close());
  it('lets Chemicals, Commercial and Reports register an invoice from the queue', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/existing/invoice';
    const invoice = { invoiceNumber: 'INV-001', invoiceAmount: '150.25', invoiceDate: '2026-11-20' };
    const ready = { deletedAt: null, status: { equals: 'Repair Done', mode: 'insensitive' }, OR: [{ invoiceNumber: null }, { invoiceNumber: '' }], invoiceAmount: null, invoiceDate: null };
    await http.get('/opportunities/pending-invoices').expect(401);
    await http.get('/opportunities/pending-invoices').set('Authorization', 'Bearer REPORTS').expect(200);
    await http.get('/opportunities/pending-invoices').set('Authorization', 'Bearer CHEMICALS').expect(200);
    expect(prisma.opportunity.findMany.mock.calls.at(-1)[0].where).toEqual(ready);
    expect(prisma.opportunity.findMany.mock.calls.at(-1)[0].select).toMatchObject({
      status: true, creationDate: true, approvalDate: true, assignedTechnician: true, invoiceNumber: true, purchaseOrder: true,
    });
    await http.patch(path).set('Authorization', 'Bearer REPORTS').send(invoice).expect(200, { id: 'existing' });
    await http.patch(path).set('Authorization', 'Bearer COMMERCIAL').send({ ...invoice, invoiceDate: '2026-11-31' }).expect(400);
    await http.patch(path).set('Authorization', 'Bearer COMMERCIAL').send(invoice).expect(200, { id: 'existing' });
    await http.patch('/opportunities/existing/status').set('Authorization', 'Bearer CHEMICALS').send({ status: 'Pending' }).expect(403);
    await http.patch('/opportunities/existing').set('Authorization', 'Bearer CHEMICALS').send({ name: 'Changed' }).expect(403);
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send({ ...invoice, name: 'Changed' }).expect(400);
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send(invoice).expect(200, { id: 'existing' });
    expect(prisma.opportunity.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'existing', ...ready },
      data: { ...invoice, invoiceDate: new Date('2026-11-20T00:00:00Z'), status: 'Converted' },
    });
    expect(prisma.opportunityEdit.create).toHaveBeenLastCalledWith({ data: { opportunityId: 'existing', userId: 'CHEMICALS', action: 'RECORD_INVOICE' } });
    const edits = prisma.opportunityEdit.create.mock.calls.length;
    prisma.opportunity.updateMany.mockResolvedValueOnce({ count: 0 });
    await http.patch(path).set('Authorization', 'Bearer COMMERCIAL').send(invoice).expect(409);
    expect(prisma.opportunityEdit.create).toHaveBeenCalledTimes(edits);
  });
  it('lists and searches paginated recorded invoices for all invoicing roles', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/recorded-invoices?search=INV&limit=10&page=2';
    await http.get(path).expect(401);
    await http.get(path).set('Authorization', 'Bearer QUALITY').expect(403);
    const invoice = { id: 'billed', propertyName: 'Property', estimateNumber: '7220', invoiceNumber: 'INV-101', invoiceAmount: '200', invoiceDate: null, status: 'Converted' };
    for (const role of ['REPORTS', 'COMMERCIAL', 'CHEMICALS', 'SUPER_ADMIN', 'OPERATIONS_DIRECTOR']) {
      prisma.opportunity.count.mockResolvedValueOnce(18);
      prisma.opportunity.findMany.mockResolvedValueOnce([invoice]);
      await http.get(path).set('Authorization', `Bearer ${role}`).expect(200, { items: [invoice], total: 18, page: 2, limit: 10 });
      expect(prisma.opportunity.findMany.mock.calls.at(-1)[0]).toMatchObject({ skip: 10, take: 10, where: {
        deletedAt: null,
        OR: [{ invoiceNumber: { not: null } }, { invoiceAmount: { not: null } }, { invoiceDate: { not: null } }],
        AND: [{ OR: expect.arrayContaining([{ invoiceNumber: { contains: 'INV', mode: 'insensitive' } }]) }],
      } });
    }
  });
  it('lets Chemicals update shared work and invoice fields on a recorded opportunity', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/existing/recorded-invoice';
    const updatedAt = new Date('2026-12-01T12:00:00Z');
    const current = { id: 'existing', propertyName: 'Property', invoiceNumber: 'INV-101', invoiceAmount: null, invoiceDate: null, status: 'Converted', updatedAt };
    const changes = { propertyName: 'New Property', name: 'Motor repair', approvalDate: '2026-11-28', assignedTechnician: 'Current Technician', invoiceAmount: '150.25' };
    await http.patch(path).send(changes).expect(401);
    await http.patch(path).set('Authorization', 'Bearer QUALITY').send(changes).expect(403);
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send({ status: 'Pending' }).expect(400);

    prisma.opportunity.findFirst.mockResolvedValueOnce(current);
    prisma.property.findMany.mockResolvedValueOnce([{ id: 'new-property', name: 'New Property' }]);
    const updated = { ...current, ...changes };
    prisma.opportunity.update.mockResolvedValueOnce(updated);
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send(changes).expect(200);
    expect(prisma.opportunityEdit.create).toHaveBeenLastCalledWith({ data: { opportunityId: 'existing', userId: 'CHEMICALS', action: 'UPDATE_INVOICE' } });
    expect(prisma.opportunity.update).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: 'existing', deletedAt: null, updatedAt },
      data: { ...changes, linkedPropertyName: 'New Property', propertyId: 'new-property', approvalDate: new Date('2026-11-28'), status: 'Converted' },
    }));
    prisma.opportunity.findFirst.mockResolvedValueOnce({ ...updated, approvalDate: new Date('2026-11-28'), creationDate: null, actualRepairDate: null });
    const detail = await http.get('/opportunities/existing').set('Authorization', 'Bearer REPORTS').expect(200);
    expect(detail.body).toMatchObject({ propertyName: 'New Property', assignedTechnician: 'Current Technician', approvalDate: '2026-11-28T00:00:00.000Z', status: 'Converted' });

    prisma.opportunity.findFirst.mockResolvedValueOnce(current);
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send({ invoiceAmount: '0' }).expect(200);
    expect(prisma.opportunity.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { invoiceAmount: '0', status: 'Converted' } }));
    prisma.opportunity.findFirst.mockResolvedValueOnce(current);
    await http.patch(path).set('Authorization', 'Bearer REPORTS').send({ invoiceNumber: null }).expect(400);
    prisma.opportunity.findFirst.mockResolvedValueOnce(null);
    await http.patch(path).set('Authorization', 'Bearer REPORTS').send({ invoiceNumber: 'INV-102' }).expect(404);
  });
  it('exports recorded invoices with the same filters and without pagination', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/recorded-invoices/export?search=INV&page=2&limit=10';
    await http.get(path).expect(401);
    await http.get(path).set('Authorization', 'Bearer QUALITY').expect(403);
    const rows = Array.from({ length: 12 }, (_, index) => ({ id: String(index), invoiceNumber: `INV-${index}` }));
    prisma.opportunity.findMany.mockResolvedValueOnce(rows);
    await http.get(path).set('Authorization', 'Bearer CHEMICALS').expect(200, rows);
    const query = prisma.opportunity.findMany.mock.calls.at(-1)[0];
    expect(query.take).toBeUndefined();
    expect(query.skip).toBeUndefined();
    expect(query.where).toMatchObject({
      deletedAt: null,
      OR: [{ invoiceNumber: { not: null } }, { invoiceAmount: { not: null } }, { invoiceDate: { not: null } }],
      AND: [{ OR: expect.arrayContaining([{ invoiceNumber: { contains: 'INV', mode: 'insensitive' } }]) }],
    });
  });
  it('uses the same opportunity when editing invoice details from Opportunities and keeps the editor internal', async () => {
    const http = request(app.getHttpServer());
    const updatedAt = new Date('2026-12-01T12:00:00Z');
    const previous = { id: 'existing', propertyName: 'Property', status: 'Converted', invoiceNumber: 'INV-101', invoiceAmount: null, invoiceDate: null, updatedAt };
    const updated = { ...previous, invoiceNumber: 'INV-202', assignedTechnician: 'Ana Ruiz' };
    prisma.opportunity.findFirst.mockResolvedValueOnce(previous);
    prisma.opportunity.update.mockResolvedValueOnce(updated);
    const edit = await http.patch('/opportunities/existing').set('Authorization', 'Bearer REPORTS')
      .send({ invoiceNumber: 'INV-202', assignedTechnician: 'Ana Ruiz' }).expect(200);
    expect(edit.body).toMatchObject({ id: previous.id, invoiceNumber: updated.invoiceNumber, assignedTechnician: updated.assignedTechnician });
    expect(edit.body).not.toHaveProperty('userId');
    expect(edit.body).not.toHaveProperty('edits');
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].where).toEqual({ id: previous.id, deletedAt: null, updatedAt });
    expect(prisma.opportunityEdit.create).toHaveBeenLastCalledWith({ data: { opportunityId: previous.id, userId: 'REPORTS', action: 'UPDATE' } });
    prisma.opportunity.count.mockResolvedValueOnce(1);
    prisma.opportunity.findMany.mockResolvedValueOnce([updated]);
    const recorded = await http.get('/opportunities/recorded-invoices').set('Authorization', 'Bearer CHEMICALS').expect(200);
    expect(recorded.body.items[0]).toMatchObject({ id: previous.id, invoiceNumber: updated.invoiceNumber, assignedTechnician: updated.assignedTechnician });
    prisma.opportunity.findFirst.mockResolvedValueOnce(updated);
    await http.patch('/opportunities/existing').set('Authorization', 'Bearer REPORTS').send({ invoiceNumber: null }).expect(400);
  });
  it('allows Commercial, Reports, Health and administrators to read the list, while rejecting unrelated areas and anonymous requests', async () => {
    await request(app.getHttpServer()).get('/opportunities').expect(401);
    for (const role of ['COMMERCIAL', 'REPORTS', 'HEALTH', 'SUPER_ADMIN', 'OPERATIONS_DIRECTOR']) await request(app.getHttpServer()).get('/opportunities').set('Authorization', `Bearer ${role}`).expect(200);
    for (const role of ['QUALITY', 'CHEMICALS']) await request(app.getHttpServer()).get('/opportunities').set('Authorization', `Bearer ${role}`).expect(403);
  });
  it('serves revision alerts to opportunity users and saves read state per account', async () => {
    const id = '71529ce3-8342-4410-8170-b5b6523b0539';
    const event = { id, estimateNumber: '7400', receivedAt: new Date('2026-12-01T14:00:00Z'), revisedDescription: 'Replacement motor', opportunity: { id: 'existing', propertyName: 'Property' } };
    const readers = new Set<string>();
    prisma.opportunityEmailReceipt = {
      findMany: jest.fn(async ({ where, select }) => {
        if (where.revisionReads) return readers.has(where.revisionReads.none.userId) ? [] : [{ id }];
        const userId = select.revisionReads.where.userId;
        return [{ ...event, revisionReads: readers.has(userId) ? [{ userId }] : [] }];
      }),
      count: jest.fn(async ({ where }) => Number(!readers.has(where.revisionReads.none.userId))),
    };
    prisma.opportunityEstimateRevisionRead = { createMany: jest.fn(async ({ data }) => {
      for (const row of data) readers.add(row.userId);
      return { count: data.length };
    }) };
    const http = request(app.getHttpServer());
    const path = '/opportunities/estimate-revisions';
    await http.get(path).expect(401);
    await http.get(path).set('Authorization', 'Bearer CHEMICALS').expect(403);
    const forReports = await http.get(path).set('Authorization', 'Bearer REPORTS').expect(200);
    expect(forReports.body).toMatchObject({ unreadCount: 1, items: [{ id, description: 'Replacement motor', unread: true }] });
    await http.patch(`${path}/${id}/read`).set('Authorization', 'Bearer REPORTS').expect(200, { markedRead: 1 });
    const after = await http.get(path).set('Authorization', 'Bearer REPORTS').expect(200);
    expect(after.body).toMatchObject({ unreadCount: 0, items: [{ id, unread: false }] });
    const forCommercial = await http.get(path).set('Authorization', 'Bearer COMMERCIAL').expect(200);
    expect(forCommercial.body.unreadCount).toBe(1);
    await http.patch(`${path}/read`).set('Authorization', 'Bearer COMMERCIAL').expect(200, { markedRead: 1 });
    expect(readers).toEqual(new Set(['REPORTS', 'COMMERCIAL']));
  });
  it('combines free-text search with a case-insensitive property filter in history, export and map', async () => {
    const http = request(app.getHttpServer());
    const name = { equals: 'timber terrace', mode: 'insensitive' };
    const filter = [{ OR: [{ propertyName: name }, { linkedPropertyName: name }, { property: { is: { name } } }] }];
    const query = '?property=timber%20terrace&search=4400';
    await http.get('/opportunities' + query).set('Authorization', 'Bearer REPORTS').expect(200);
    const where = prisma.opportunity.count.mock.calls.at(-1)[0].where;
    expect(where.AND).toEqual(filter);
    expect(where.OR).toContainEqual({ estimateNumber: { contains: '4400', mode: 'insensitive' } });
    await http.get('/opportunities/export' + query).set('Authorization', 'Bearer REPORTS').expect(200);
    expect(prisma.opportunity.findMany.mock.calls.at(-1)[0].where).toEqual(where);
    await http.get('/opportunities/approved-map' + query).set('Authorization', 'Bearer REPORTS').expect(200);
    expect(prisma.opportunity.findMany.mock.calls.at(-1)[0].where.AND[0]).toEqual(where);
  });
  it('lets Reports read and manage categories and subcategories', async () => {
    const http = request(app.getHttpServer());
    const category = { id: 'edf8ad70-cbda-4bf1-a348-7324eaba7b78', name: 'Plumbing' };
    const subcategory = { id: '71529ce3-8342-4410-8170-b5b6523b0539', name: 'Valves', category };
    prisma.opportunityCategory.create.mockResolvedValueOnce(category);
    prisma.opportunitySubcategory.create.mockResolvedValueOnce(subcategory);
    await http.get('/opportunities/category-catalog').set('Authorization', 'Bearer REPORTS').expect(200, []);
    await http.post('/opportunities/category-catalog').set('Authorization', 'Bearer QUALITY').send({ name: 'Plumbing' }).expect(403);
    await http.post('/opportunities/category-catalog').set('Authorization', 'Bearer COMMERCIAL').send({ name: ' ' }).expect(400);
    await http.post('/opportunities/category-catalog').set('Authorization', 'Bearer REPORTS').send({ name: ' Plumbing ' }).expect(201, category);
    expect(prisma.opportunityCategory.create.mock.calls.at(-1)[0].data).toEqual({ name: 'Plumbing', nameKey: 'plumbing' });
    await http.post(`/opportunities/category-catalog/${category.id}/subcategories`).set('Authorization', 'Bearer REPORTS').send({ name: 'Valves' }).expect(201, subcategory);
    expect(prisma.opportunitySubcategory.create.mock.calls.at(-1)[0].data).toEqual({ name: 'Valves', nameKey: 'valves', category: { connect: { id: category.id } } });
  });
  it('lets opportunity editors add a reusable contractor and matches case variants to the same option', async () => {
    const http = request(app.getHttpServer());
    const authorization = 'Bearer REPORTS';
    const path = '/opportunities/contractor-options';
    await http.post(path).set('Authorization', 'Bearer CHEMICALS').send({ name: 'Humberto/ Motors' }).expect(403);
    await http.post(path).set('Authorization', authorization).send({ name: '  ' }).expect(400);
    await http.post(path).set('Authorization', authorization).send({ name: '  humberto/   motors  ' }).expect(201, { name: 'Humberto/ Motors' });
    expect(prisma.opportunityContractor.upsert.mock.calls.at(-1)[0].where).toEqual({ nameKey: 'humberto/ motors' });
    const list = await http.get('/opportunities').set('Authorization', authorization).expect(200);
    expect(list.body.facets.contractorOptions).toEqual(['Humberto/ Motors']);
    prisma.opportunityContractor.upsert.mockResolvedValueOnce({ name: 'Brian/ Responsable Pools' });
    await http.post(path).set('Authorization', authorization).send({ name: 'Brian' }).expect(201, { name: 'Brian/ Responsable Pools' });
    expect(prisma.opportunityContractor.upsert.mock.calls.at(-1)[0].where).toEqual({ nameKey: 'brian/ responsable pools' });
    await http.get('/opportunities?contractor=Blue%20Life').set('Authorization', authorization).expect(200);
    expect(prisma.opportunity.count.mock.calls.at(-1)[0].where.contractor).toBe('BlueLife Pools');
  });
  it('validates, replaces and clears subcategory selections independently of legacy categories', async () => {
    const http = request(app.getHttpServer());
    const id = '71529ce3-8342-4410-8170-b5b6523b0539';
    const authorization = 'Bearer REPORTS';
    prisma.opportunitySubcategory.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await http.patch('/opportunities/existing/work').set('Authorization', authorization).send({ subcategoryIds: [id, id] }).expect(400);
    await http.patch('/opportunities/existing/work').set('Authorization', authorization).send({ subcategoryIds: [id] }).expect(400);
    await http.patch('/opportunities/existing/work').set('Authorization', authorization).send({ subcategoryIds: [id] }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ subcategories: { set: [{ id }] } });
    await http.patch('/opportunities/existing/work').set('Authorization', authorization).send({ subcategoryIds: [] }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ subcategories: { set: [] } });
    await http.get('/opportunities?category=Plumbing&property=Sample').set('Authorization', authorization).expect(200);
    expect(prisma.opportunity.count.mock.calls.at(-1)[0].where.AND).toContainEqual({
      OR: [{ categories: { has: 'Plumbing' } }, { subcategories: { some: { category: { name: 'Plumbing' } } } }],
    });
  });
  it('returns calculated approval, repair and invoice times when reading records or changing dates', async () => {
    const http = request(app.getHttpServer());
    const record = { id: 'existing', propertyName: 'Property', creationDate: new Date('2026-11-27'), approvalDate: new Date('2026-11-28'), actualRepairDate: new Date('2026-11-30'), invoiceDate: new Date('2026-12-04'), approvalTime: '99', repairTime: '99', invoiceTime: '99' };
    prisma.opportunity.findFirst.mockResolvedValueOnce(record);
    const detail = await http.get('/opportunities/existing').set('Authorization', 'Bearer REPORTS').expect(200);
    expect(detail.body.approvalTime).toBe('1');
    expect(detail.body.repairTime).toBe('2');
    expect(detail.body.invoiceTime).toBe('4');
    prisma.opportunity.update.mockResolvedValueOnce({ ...record, approvalDate: new Date('2026-11-30') });
    const updated = await http.patch('/opportunities/existing/work').set('Authorization', 'Bearer REPORTS').send({ approvalDate: '2026-11-30' }).expect(200);
    expect(updated.body.approvalTime).toBe('3');
    expect(updated.body.repairTime).toBe('0');
    prisma.opportunity.update.mockResolvedValueOnce({ ...record, actualRepairDate: record.invoiceDate });
    const invoicedSameDay = await http.patch('/opportunities/existing/work').set('Authorization', 'Bearer REPORTS').send({ actualRepairDate: '2026-12-04' }).expect(200);
    expect(invoicedSameDay.body.invoiceTime).toBe('0');
    prisma.opportunity.findFirst.mockResolvedValueOnce({ ...record, invoiceDate: new Date('2026-11-29') });
    const invoiceBeforeRepair = await http.get('/opportunities/existing').set('Authorization', 'Bearer REPORTS').expect(200);
    expect(invoiceBeforeRepair.body.invoiceTime).toBeNull();
    prisma.opportunity.findFirst.mockResolvedValueOnce({ ...record, invoiceDate: null });
    const missingInvoiceDate = await http.get('/opportunities/existing').set('Authorization', 'Bearer REPORTS').expect(200);
    expect(missingInvoiceDate.body.invoiceTime).toBeNull();
    prisma.opportunity.update.mockResolvedValueOnce({ ...record, actualRepairDate: new Date('2026-11-27') });
    const reversed = await http.patch('/opportunities/existing/work').set('Authorization', 'Bearer REPORTS').send({ actualRepairDate: '2026-11-27' }).expect(200);
    expect(reversed.body.repairTime).toBeNull();
  });
  it('lets Reports create and fully edit records, import CSV, and manage mailbox intake', async () => {
    const http = request(app.getHttpServer());
    const authorization = 'Bearer REPORTS';
    await http.get('/opportunities/existing').set('Authorization', authorization).expect(200);
    const exported = await http.get('/opportunities/export').set('Authorization', authorization).expect(200);
    await http.post('/opportunities').set('Authorization', authorization).send({ propertyName: 'Property' }).expect(201);
    await http.patch('/opportunities/existing').set('Authorization', authorization).send({ status: 'Accepted', invoiceNumber: 'INV-001' }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ status: 'Accepted', invoiceNumber: 'INV-001' });
    const file = Buffer.from(exported.text + '\r\n' + ['Property', ...Array<string>(22).fill('')].join(','));
    await http.post('/opportunities/import').set('Authorization', authorization).attach('file', file, 'source.csv').expect(201);
    await http.get('/opportunities/integration').set('Authorization', authorization).expect(200);
    await http.patch('/opportunities/mail').set('Authorization', authorization).send({ enabled: true }).expect(200);
    await http.post('/opportunities/mail/sync').set('Authorization', authorization).expect(201);
    await http.get('/opportunities/mail/review').set('Authorization', authorization).expect(200);
    await http.post('/opportunities/mail/review/message/link').set('Authorization', authorization).send({ opportunityId: 'existing' }).expect(201);
    await http.post('/opportunities/mail/review/message').set('Authorization', authorization).send({ propertyName: 'Property' }).expect(201);
  });
  it('lets Reports save or clear a PO code through the work editor', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/existing/work';
    const authorization = 'Bearer REPORTS';
    prisma.opportunity.update.mockResolvedValueOnce({ id: 'existing', purchaseOrder: '0007-A' });
    const updated = await http.patch(path).set('Authorization', authorization).send({ purchaseOrder: ' 0007-A ' }).expect(200);
    expect(updated.body.purchaseOrder).toBe('0007-A');
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ purchaseOrder: '0007-A' });
    await http.patch(path).set('Authorization', authorization).send({ purchaseOrder: null }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ purchaseOrder: null });
  });
  it('lets Reports update the status without accepting changes to other fields', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/existing/status';
    const authorization = 'Bearer REPORTS';
    await http.patch(path).send({ status: 'Accepted' }).expect(401);
    await http.patch(path).set('Authorization', 'Bearer QUALITY').send({ status: 'Accepted' }).expect(403);
    await http.patch(path).set('Authorization', authorization).send({ status: 'Accepted', estimateAmount: '400' }).expect(400);
    await http.patch(path).set('Authorization', authorization).send({}).expect(400);
    await http.patch(path).set('Authorization', authorization).send({ status: 'Accepted' }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ status: 'Accepted' });
    await http.patch(path).set('Authorization', authorization).send({ status: null }).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({ status: null });
  });
  it('lets Reports edit work details while restricting invoice fields and other roles', async () => {
    const http = request(app.getHttpServer());
    const path = '/opportunities/existing/work';
    const work = { name: 'Updated repair', categories: ['Filter'], actualRepairDate: '2026-11-20' };
    await http.patch(path).set('Authorization', 'Bearer CHEMICALS').send(work).expect(403);
    for (const field of ['invoiceNumber', 'invoiceAmount', 'invoiceDate', 'invoiceTime']) {
      await http.patch(path).set('Authorization', 'Bearer REPORTS').send({ ...work, [field]: null }).expect(400);
    }
    await http.patch(path).set('Authorization', 'Bearer REPORTS').send(work).expect(200);
    expect(prisma.opportunity.update.mock.calls.at(-1)[0].data).toEqual({
      ...work, actualRepairDate: new Date('2026-11-20T00:00:00Z'),
    });
  });
  it('lets Reports and administrators soft-delete opportunities and keeps integration credentials private', async () => {
    await request(app.getHttpServer()).delete('/opportunities/existing').set('Authorization', 'Bearer COMMERCIAL').expect(403);
    for (const role of ['REPORTS', 'SUPER_ADMIN', 'OPERATIONS_DIRECTOR']) {
      await request(app.getHttpServer()).delete('/opportunities/existing').set('Authorization', `Bearer ${role}`).expect(200);
      expect(prisma.opportunity.update.mock.calls.at(-1)[0].data.deletedAt).toBeInstanceOf(Date);
    }
    const result = await request(app.getHttpServer()).get('/opportunities/integration').set('Authorization', 'Bearer COMMERCIAL').expect(200);
    expect(JSON.stringify(result.body)).not.toContain('test-intake-key');
  });
  it('validates pagination, date ranges and unknown mutation fields at the API boundary', async () => {
    await request(app.getHttpServer()).get('/opportunities?page=-1').set('Authorization', 'Bearer COMMERCIAL').expect(400);
    await request(app.getHttpServer()).get('/opportunities?from=2026-12-01&to=2026-01-01').set('Authorization', 'Bearer COMMERCIAL').expect(400);
    await request(app.getHttpServer()).post('/opportunities').set('Authorization', 'Bearer COMMERCIAL').send({ propertyName: 'Property', source: 'POWER_AUTOMATE', sourceMetadata: {} }).expect(400);
    await request(app.getHttpServer()).post('/opportunities').set('Authorization', 'Bearer COMMERCIAL').send({ propertyName: 'Property', estimateAmount: '1.2345' }).expect(400);
  });
  it('accepts external automation only with the separate intake key and valid required data', async () => {
    const body = { externalId: 'message-id', mailbox: 'ximena.velosa@bluelifepools.com', receivedAt: '2026-11-13T14:25:00Z', propertyName: 'Property', estimateNumber: '7200', estimateAmount: '1250.50' };
    await request(app.getHttpServer()).post('/opportunities/automation').send(body).expect(401);
    await request(app.getHttpServer()).post('/opportunities/automation').set('x-opportunities-key', 'wrong').send(body).expect(401);
    await request(app.getHttpServer()).post('/opportunities/automation').set('x-opportunities-key', 'test-intake-key').send({ ...body, receivedAt: 'invalid' }).expect(400);
    await request(app.getHttpServer()).post('/opportunities/automation').set('x-opportunities-key', 'test-intake-key').send({ ...body, externalId: '  ' }).expect(400);
    await request(app.getHttpServer()).post('/opportunities/automation').set('x-opportunities-key', 'test-intake-key').send(body).expect(201);
    expect(prisma.opportunity.upsert).toHaveBeenCalled();
  });
  it('keeps CSV import authenticated and rejects wrong or incomplete uploads', async () => {
    await request(app.getHttpServer()).post('/opportunities/import').attach('file', Buffer.from('Title\nProperty'), 'source.csv').expect(401);
    await request(app.getHttpServer()).post('/opportunities/import').set('Authorization', 'Bearer COMMERCIAL').attach('file', Buffer.from('Title\nProperty'), 'source.csv').expect(400);
    await request(app.getHttpServer()).post('/opportunities/import').set('Authorization', 'Bearer COMMERCIAL').attach('file', Buffer.from('test'), 'source.txt').expect(400);
  });
  it('keeps direct email sync, pause and review routes behind application authentication', async () => {
    await request(app.getHttpServer()).post('/opportunities/mail/sync').expect(401);
    await request(app.getHttpServer()).patch('/opportunities/mail').send({ enabled: true }).expect(401);
    await request(app.getHttpServer()).post('/opportunities/mail/sync').set('Authorization', 'Bearer QUALITY').expect(403);
    await request(app.getHttpServer()).post('/opportunities/mail/sync').set('Authorization', 'Bearer COMMERCIAL').expect(201);
    await request(app.getHttpServer()).patch('/opportunities/mail').set('Authorization', 'Bearer COMMERCIAL').send({ enabled: 'yes' }).expect(400);
    await request(app.getHttpServer()).get('/opportunities/mail/review').set('Authorization', 'Bearer COMMERCIAL').expect(200);
  });
  it('protects the approved map with the same read access and validates its filters', async () => {
    await request(app.getHttpServer()).get('/opportunities/approved-map').expect(401);
    await request(app.getHttpServer()).get('/opportunities/approved-map').set('Authorization', 'Bearer QUALITY').expect(403);
    for (const role of ['COMMERCIAL', 'REPORTS', 'HEALTH', 'SUPER_ADMIN', 'OPERATIONS_DIRECTOR']) await request(app.getHttpServer()).get('/opportunities/approved-map').set('Authorization', `Bearer ${role}`).expect(200);
    await request(app.getHttpServer()).get('/opportunities/approved-map?from=bad').set('Authorization', 'Bearer COMMERCIAL').expect(400);
  });
});
