import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { PrismaService } from '../prisma/prisma.service';
import { OpportunityXimeUpdatesController } from './opportunity-xime-updates.controller';

const requestFor = (email: string) => ({ appUser: { email, role: 'SUPER_ADMIN' } }) as AuthenticatedRequest;

describe('Private Updates access', () => {
  const data = { count: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() };
  const approvals = { findMany: jest.fn() };
  const opportunities = { findMany: jest.fn() };
  const reviews = { findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() };
  const prisma = {
    opportunityApproverChange: data, salesActivity: approvals, opportunity: opportunities, privateUpdateReview: reviews,
  } as unknown as PrismaService;
  const query = { status: 'pending' as const, page: 1 };
  const owner = requestFor('TECHNOLOGY@bluelifepools.com');

  beforeEach(() => jest.clearAllMocks());

  it.each(['ximenam@bluelifepools.com', 'another-admin@example.test'])('does not read or change records for %s', async (email) => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    const other = requestFor(email);
    expect(controller.access(other)).toEqual({ enabled: false });
    await expect(controller.list(other, query)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.list(other, { ...query, kind: 'proposals' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.list(other, { ...query, kind: 'mismatches' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.review(other, 'change-id', { reviewed: true })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.reviewCurrent(other, 'change-id', { reviewed: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(data.count).not.toHaveBeenCalled();
    expect(data.findMany).not.toHaveBeenCalled();
    expect(data.updateMany).not.toHaveBeenCalled();
    expect(approvals.findMany).not.toHaveBeenCalled();
    expect(opportunities.findMany).not.toHaveBeenCalled();
    expect(reviews.upsert).not.toHaveBeenCalled();
  });

  it('lets the Technology account mark a change reviewed and reopen it', async () => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    expect(controller.access(owner)).toEqual({ enabled: true });
    await controller.review(owner, 'change-id', { reviewed: true });
    await controller.review(owner, 'change-id', { reviewed: false });
    expect(data.updateMany.mock.calls).toEqual([
      [{ where: { id: 'change-id', reviewedAt: null }, data: { reviewedAt: expect.any(Date) } }],
      [{ where: { id: 'change-id', reviewedAt: { not: null } }, data: { reviewedAt: null } }],
    ]);
  });

  it('lists approved Commercial proposals with a review key tied to the approval timestamp', async () => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    const approvedAt = new Date('2026-12-14T11:00:00Z');
    const proposal = { id: 'p', propertyId: 'property', property: { name: 'Sun Court' }, proposalData: { internalName: '2027 renewal' }, approvedAt };
    approvals.findMany.mockResolvedValue([proposal]);
    reviews.findMany.mockResolvedValue([]);
    const result = await controller.list(owner, { ...query, kind: 'proposals' });
    expect(approvals.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { type: 'PROPOSAL', status: 'APPROVED', approvedAt: { not: null }, property: { deletedAt: null } },
    }));
    expect(result.items).toEqual([expect.objectContaining({ propertyName: 'Sun Court', proposalName: '2027 renewal', activityId: 'p', createdAt: approvedAt })]);
    const key = result.items[0].id;
    await controller.reviewCurrent(owner, key, { reviewed: true });
    expect(reviews.upsert).toHaveBeenCalledWith({ where: { key }, create: { key }, update: {} });
    reviews.findMany.mockResolvedValue([{ key, reviewedAt: approvedAt }]);
    expect((await controller.list(owner, { ...query, kind: 'proposals' })).items).toEqual([]);
    expect((await controller.list(owner, { ...query, kind: 'proposals', status: 'reviewed' })).items).toHaveLength(1);
    approvals.findMany.mockResolvedValue([{ ...proposal, approvedAt: new Date('2026-12-15T11:00:00Z') }]);
    reviews.findMany.mockResolvedValue([]);
    expect((await controller.list(owner, { ...query, kind: 'proposals' })).items[0].id).not.toBe(key);
  });

  it('compares only the latest valid approver and accepts a case-insensitive match anywhere in Estimate Emails', async () => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    const property = {
      id: 'property', name: 'Sun Court', contacts: [],
      opportunityEstimateContact: { emails: 'team@example.com', recipientNames: {} },
    };
    const record = (id: string, approvedBy: string, approval: string, creation: string) => ({
      id, approvedBy, property, estimateNumber: id, approvalDate: new Date(approval), creationDate: new Date(creation),
      receivedAt: null, createdAt: new Date(creation),
    });
    opportunities.findMany.mockResolvedValue([
      record('old', 'team@example.com', '2026-12-01', '2026-11-29'),
      record('invalid', 'pending @ confirmation', '2026-12-13', '2026-11-29'),
      record('latest', 'Alex <Alex@example.com>', '2026-12-12', '2026-11-28'),
    ]);
    reviews.findMany.mockResolvedValue([]);
    const result = await controller.list(owner, { ...query, kind: 'mismatches' });
    expect(result.items).toEqual([expect.objectContaining({
      opportunityId: 'latest', previousEmails: 'team@example.com', newEmail: 'alex@example.com', newName: 'Alex',
    })]);
    property.opportunityEstimateContact.emails = 'team@example.com\nALEX@example.com';
    expect((await controller.list(owner, { ...query, kind: 'mismatches' })).items).toEqual([]);
  });
});
