import type { Prisma } from '@prisma/client';
import { isEmail } from 'class-validator';

export function opportunityApprover(value: unknown) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (isEmail(text)) return { email: text.toLowerCase() };
  const match = /^([^<>]*)<([^<>]+)>$/.exec(text) ?? /^([^()]*)\(([^()]+)\)$/.exec(text);
  if (!match || !isEmail(match[2].trim())) return null;
  const name = match[1].trim().replace(/^"|"$/g, '');
  return { email: match[2].trim().toLowerCase(), name: name && name.length <= 200 ? name : undefined };
}

export async function syncOpportunityApprover(
  tx: Prisma.TransactionClient,
  propertyId: string | null,
  approver: NonNullable<ReturnType<typeof opportunityApprover>>,
) {
  if (!propertyId) return;
  const property = await tx.property.findFirst({
    where: { id: propertyId, deletedAt: null, lifecycleStatus: { not: 'INACTIVE' } },
    select: { opportunityEstimateContact: true },
  });
  if (!property) return;
  const directory = property.opportunityEstimateContact;
  const previousNames = (directory?.recipientNames ?? {}) as Record<string, string>;
  const nameChanged = Boolean(approver.name && previousNames[approver.email] !== approver.name);
  if (directory?.emails === approver.email && !nameChanged) return;
  const names = approver.name ? { ...previousNames, [approver.email]: approver.name } : previousNames;

  await tx.opportunityEstimateContact.upsert({
    where: { propertyId },
    create: { propertyId, emails: approver.email, recipientNames: names },
    update: { emails: approver.email, ...(nameChanged ? { recipientNames: names } : {}) },
  });
}
