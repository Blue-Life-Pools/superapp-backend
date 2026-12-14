import { createHash } from 'node:crypto';
import { isEmail } from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import { opportunityApprover } from './opportunity-approver';

export type PrivateUpdateKind = 'proposals' | 'mismatches';

function reviewKey(kind: 'proposal' | 'mismatch', ...values: string[]) {
  return `${kind}-${createHash('sha256').update(JSON.stringify(values)).digest('hex')}`;
}

async function proposalApprovals(prisma: PrismaService) {
  const proposals = await prisma.salesActivity.findMany({
    where: { type: 'PROPOSAL', status: 'APPROVED', approvedAt: { not: null }, property: { deletedAt: null } },
    select: { id: true, propertyId: true, approvedAt: true, proposalData: true, property: { select: { name: true } } },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
  });
  return proposals.flatMap(proposal => {
    if (!proposal.approvedAt) return [];
    const data = proposal.proposalData;
    const name = data && typeof data === 'object' && !Array.isArray(data) ? data.internalName : null;
    return [{
      id: reviewKey('proposal', proposal.id, proposal.approvedAt.toISOString()),
      propertyId: proposal.propertyId, propertyName: proposal.property.name,
      activityId: proposal.id, proposalName: typeof name === 'string' ? name : null,
      createdAt: proposal.approvedAt,
    }];
  });
}

async function emailMismatches(prisma: PrismaService) {
  const records = await prisma.opportunity.findMany({
    where: {
      deletedAt: null, approvedBy: { contains: '@' },
      property: { deletedAt: null, lifecycleStatus: { not: 'INACTIVE' } },
    },
    select: {
      id: true, estimateNumber: true, approvedBy: true, approvalDate: true, creationDate: true, receivedAt: true, createdAt: true,
      property: { select: {
        id: true, name: true,
        opportunityEstimateContact: { select: { emails: true, recipientNames: true } },
        contacts: { take: 1, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }], select: { contact: { select: { email: true } } } },
      } },
    },
  });
  const dates = (record: (typeof records)[number]) => record.approvalDate ?? record.creationDate ?? record.receivedAt ?? record.createdAt;
  records.sort((a, b) => dates(b).getTime() - dates(a).getTime()
    || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  const seen = new Set<string>();
  return records.flatMap(record => {
    const { property } = record;
    const approver = opportunityApprover(record.approvedBy);
    if (!property || !approver || seen.has(property.id)) return [];
    seen.add(property.id);
    const directory = property.opportunityEstimateContact;
    const currentEmails = (directory?.emails ?? property.contacts[0]?.contact.email ?? '')
      .split('\n').map(email => email.trim()).filter(email => isEmail(email));
    const canonical = [...new Set(currentEmails.map(email => email.toLowerCase()))].sort();
    if (canonical.includes(approver.email)) return [];
    const names = directory?.recipientNames;
    const directoryName = names && typeof names === 'object' && !Array.isArray(names) ? names[approver.email] : null;
    return [{
      id: reviewKey('mismatch', record.id, approver.email, ...canonical),
      propertyName: property.name, opportunityId: record.id, estimateNumber: record.estimateNumber,
      previousEmails: currentEmails.join('\n'), newEmail: approver.email,
      newName: approver.name ?? (typeof directoryName === 'string' ? directoryName : null),
      createdAt: dates(record),
    }];
  });
}

export async function listPrivateUpdates(
  prisma: PrismaService, kind: PrivateUpdateKind, query: { status: 'pending' | 'reviewed'; search?: string; page: number },
) {
  const items = kind === 'proposals' ? await proposalApprovals(prisma) : await emailMismatches(prisma);
  const reviews = items.length ? await prisma.privateUpdateReview.findMany({
    where: { key: { in: items.map(item => item.id) } },
  }) : [];
  const reviewedAt = new Map(reviews.map(review => [review.key, review.reviewedAt]));
  const text = query.search?.trim().toLowerCase() ?? '';
  const matches = items.filter(item => reviewedAt.has(item.id) === (query.status === 'reviewed')
    && (!text || [item.propertyName, ...('activityId' in item ? [item.proposalName] :
      [item.estimateNumber, item.previousEmails, item.newEmail, item.newName])]
      .some(value => value?.toLowerCase().includes(text))));
  const pageSize = 25;
  const page = Math.min(query.page, Math.max(1, Math.ceil(matches.length / pageSize)));
  return {
    items: matches.slice((page - 1) * pageSize, page * pageSize)
      .map(item => ({ ...item, reviewedAt: reviewedAt.get(item.id) ?? null })),
    total: matches.length, page, pageSize, pending: items.length - reviews.length,
  };
}
