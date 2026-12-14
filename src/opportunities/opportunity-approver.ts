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
  const previousSources = (directory?.recipientSources ?? {}) as Record<string, string>;
  const manualRecipients = (directory?.emails ?? '').split('\n').filter(address => {
    const key = address.toLowerCase();
    return key !== approver.email && ['HOME', 'COMMERCIAL'].includes(previousSources[key]);
  });
  const emails = [approver.email, ...manualRecipients].join('\n');
  const recipientSources = Object.fromEntries([
    [approver.email, ['HOME', 'COMMERCIAL'].includes(previousSources[approver.email]) ? previousSources[approver.email] : 'APPROVED_BY'],
    ...manualRecipients.map(email => [email.toLowerCase(), previousSources[email.toLowerCase()]]),
  ]);
  const nameChanged = Boolean(approver.name && previousNames[approver.email] !== approver.name);
  const sourceChanged = Object.keys(previousSources).length !== Object.keys(recipientSources).length
    || Object.entries(recipientSources).some(([email, source]) => source !== previousSources[email]);
  if (directory?.emails === emails && !nameChanged && !sourceChanged) return;
  const names = approver.name ? { ...previousNames, [approver.email]: approver.name } : previousNames;

  await tx.opportunityEstimateContact.upsert({
    where: { propertyId },
    create: { propertyId, emails, recipientNames: names, recipientSources },
    update: { emails, recipientSources, ...(nameChanged ? { recipientNames: names } : {}) },
  });
}
