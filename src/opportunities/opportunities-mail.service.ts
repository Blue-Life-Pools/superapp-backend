import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { MicrosoftGraphService } from '../microsoft-graph/microsoft-graph.service';
import { PrismaService } from '../prisma/prisma.service';
import { buildPropertyMatches, normalizeOpportunity, propertyKey } from './opportunity-data';
import { opportunitySubcategoryLinks } from './opportunity-taxonomy';
import { emailIdentity, estimateSender, opportunityMailbox, parseEstimateEmail, type EmailOpportunityFields, type EstimateMessage } from './opportunity-email';
import { readEstimatePdf } from './opportunity-estimate-pdf';
import { OpportunityInputDto } from './opportunities.dto';
import { opportunityApprover, syncOpportunityApprover } from './opportunity-approver';

type MessagePage = { value: EstimateMessage[]; '@odata.nextLink'?: string };
type EstimateAttachment = { id: string; name?: string; contentType?: string; size?: number; isInline?: boolean; contentBytes?: string; '@odata.type'?: string };
const connectionId = 'estimates';
const identity = (messageId: string) => ({ mailbox: opportunityMailbox, messageId });
const descriptionKey = (value: string | null | undefined) => (value ?? '').replace(/<br\s*\/?\s*>/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const emailDescription = (fields: Prisma.JsonValue | null) => {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return undefined;
  return typeof fields.name === 'string' ? fields.name : undefined;
};
const safeError = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  if (/Missing Microsoft integration/.test(message)) return 'Microsoft 365 credentials are not configured on the server.';
  if (/authentication failed/.test(message)) return 'Microsoft 365 authentication failed. Check the application credentials.';
  if (/Graph request failed \((401|403)\)/.test(message)) return 'Microsoft 365 denied mailbox access. Check application Mail.Read permission and mailbox access.';
  if (/Graph request failed \(429\)/.test(message)) return 'Microsoft 365 is limiting requests. The next sync will retry this page.';
  return 'Email sync could not finish. Saved records are retained and the next sync resumes safely.';
};

@Injectable()
export class OpportunitiesMailService {
  constructor(private readonly prisma: PrismaService, private readonly graph: MicrosoftGraphService, private readonly config: ConfigService) {}

  private configured() { return ['MICROSOFT_TENANT_ID', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'].every(key => Boolean(this.config.get<string>(key)?.trim())); }
  async status() {
    const [connection, counts, latest, pending] = await Promise.all([
      this.prisma.opportunityMailConnection.findUnique({ where: { id: connectionId } }),
      this.prisma.opportunityEmailReceipt.groupBy({ by: ['status'], where: { mailbox: opportunityMailbox }, _count: { _all: true } }),
      this.prisma.opportunityEmailReceipt.findFirst({ where: { mailbox: opportunityMailbox }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
      this.prisma.opportunityMailNotification.count({ where: { status: { not: 'DONE' } } }),
    ]);
    const count = (status: string) => counts.find(row => row.status === status)?._count._all || 0;
    return {
      provider: 'Microsoft 365', configured: this.configured(), mailbox: opportunityMailbox,
      enabled: connection?.enabled || false, automatic: Boolean(connection?.enabled && connection.subscriptionId && connection.subscriptionExpiresAt && connection.subscriptionExpiresAt > new Date() && !connection.subscriptionError),
      trigger: 'EMAIL_RECEIVED', pendingNotifications: pending,
      lastNotificationAt: connection?.lastNotificationAt || null, lastNotificationProcessedAt: connection?.lastNotificationProcessedAt || null,
      lastSyncAt: connection?.lastSyncAt || null, lastScheduledSyncAt: connection?.lastScheduledSyncAt || null,
      lastReceivedAt: latest?.receivedAt || null, lastError: connection?.subscriptionError || connection?.notificationError || connection?.lastError || null,
      hasMore: Boolean(connection?.nextLink), imported: count('IMPORTED'), linked: count('LINKED'), review: count('NEEDS_REVIEW'),
      schedule: 'When an email arrives',
    };
  }
  async setEnabled(enabled: boolean) {
    if (enabled) {
      if (!this.configured()) throw new ServiceUnavailableException('Microsoft 365 credentials are not configured on the server.');
      try { await this.graph.request(`/users/${encodeURIComponent(opportunityMailbox)}/messages?$top=1&$select=id`, { signal: AbortSignal.timeout(20000) }); }
      catch (error) { throw new ServiceUnavailableException(safeError(error)); }
    }
    await this.prisma.opportunityMailConnection.upsert({ where: { id: connectionId }, create: { id: connectionId, mailbox: opportunityMailbox, enabled }, update: { enabled, lastError: null } });
    return this.status();
  }
  async reviewMessages() {
    const messages = await this.prisma.opportunityEmailReceipt.findMany({ where: { mailbox: opportunityMailbox, status: 'NEEDS_REVIEW' }, orderBy: { receivedAt: 'desc' }, take: 50, select: { id: true, subject: true, receivedAt: true, reason: true, parsedFields: true, estimateNumber: true, propertyName: true } });
    if (!messages.length) return [];
    const [rows, properties] = await Promise.all([
      this.prisma.opportunity.findMany({ where: { deletedAt: null, estimateNumber: { in: messages.flatMap(row => row.estimateNumber ? [row.estimateNumber] : []) } }, select: { id: true, propertyId: true, propertyName: true, linkedPropertyName: true, estimateNumber: true, estimateAmount: true, creationDate: true, status: true } }),
      this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
    ]);
    const match = buildPropertyMatches(properties);
    return messages.map(message => ({ ...message, candidates: rows.filter(row => row.estimateNumber === message.estimateNumber && this.sameProperty(row, message.propertyName, match(message.propertyName ? [message.propertyName] : []))) }));
  }
  private sameProperty(row: { propertyId: string | null; propertyName: string; linkedPropertyName: string | null }, name: string | null, propertyId: string | null) {
    return Boolean((propertyId && row.propertyId === propertyId) || (name && [row.propertyName, row.linkedPropertyName].some(value => value && propertyKey(value) === propertyKey(name))));
  }
  async linkReview(id: string, opportunityId: string) {
    const review = (await this.reviewMessages()).find(row => row.id === id);
    if (!review || !review.candidates.some(row => row.id === opportunityId)) throw new BadRequestException('Choose an existing record for this estimate and property.');
    const changed = await this.prisma.opportunityEmailReceipt.updateMany({ where: { id, status: 'NEEDS_REVIEW' }, data: { status: 'LINKED', reason: null, opportunityId } });
    if (!changed.count) throw new NotFoundException('This email no longer needs review.');
    return { id: opportunityId };
  }
  async resolveReview(id: string, input: OpportunityInputDto) {
    let fields: Record<string, unknown>;
    try { fields = normalizeOpportunity(input); } catch (error) { throw new BadRequestException((error as Error).message); }
    const approver = opportunityApprover(fields.approvedBy);
    if (approver) fields.approvedBy = approver.email;
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
    const propertyId = buildPropertyMatches(properties)([fields.propertyName as string]);
    return this.prisma.$transaction(async tx => {
      const receipt = await tx.opportunityEmailReceipt.findUnique({ where: { id } });
      if (!receipt || receipt.status !== 'NEEDS_REVIEW') throw new NotFoundException('This email no longer needs review.');
      const claim = await tx.opportunityEmailReceipt.updateMany({ where: { id, status: 'NEEDS_REVIEW' }, data: { status: 'PROCESSING' } });
      if (!claim.count) throw new NotFoundException('This email no longer needs review.');
      const message = { id: receipt.messageId, receivedDateTime: receipt.receivedAt.toISOString() };
      const subcategories = input.subcategoryIds ? { connect: await opportunitySubcategoryLinks(tx, input.subcategoryIds) } : undefined;
      const created = await tx.opportunity.create({ data: { ...fields, subcategories, propertyName: fields.propertyName as string, propertyId, source: 'MICROSOFT_365', sourceRecordId: emailIdentity(message), sourceMailbox: opportunityMailbox, receivedAt: receipt.receivedAt, sourceMetadata: { subject: receipt.subject, reviewed: true } } as Prisma.OpportunityUncheckedCreateInput });
      if (approver) await syncOpportunityApprover(tx, propertyId, approver);
      await tx.opportunityEmailReceipt.update({ where: { id }, data: { status: 'IMPORTED', reason: null, opportunityId: created.id } });
      return { id: created.id };
    }, approver && propertyId ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : undefined);
  }
  private graphPath(nextLink: string) {
    const url = new URL(nextLink);
    if (url.origin !== 'https://graph.microsoft.com' || decodeURIComponent(url.pathname).toLowerCase() !== `/v1.0/users/${opportunityMailbox}/messages`) throw new Error('Invalid Microsoft Graph pagination link.');
    return url.pathname.slice('/v1.0'.length) + url.search;
  }
  private async firstScanDate(now: Date) {
    const explicit = this.config.get<string>('OPPORTUNITIES_MAIL_START_DATE')?.trim();
    if (explicit) { const date = new Date(explicit); if (Number.isFinite(date.getTime()) && date <= now) return date; throw new Error('Invalid mail start date.'); }
    const latest = await this.prisma.opportunity.findFirst({ where: { source: 'CSV', creationDate: { lte: now } }, orderBy: { creationDate: { sort: 'desc', nulls: 'last' } }, select: { creationDate: true } });
    return new Date(latest?.creationDate ? latest.creationDate.getTime() - 2 * 86400000 : now.getTime() - 7 * 86400000);
  }
  async sync(kind: 'manual' | 'scheduled' = 'manual', maxPages = 2, now = new Date()) {
    const connection = await this.prisma.opportunityMailConnection.findUnique({ where: { id: connectionId } });
    if (!connection?.enabled) return { paused: true, created: 0, linked: 0, review: 0, scanned: 0, hasMore: false };
    if (!this.configured()) throw new ServiceUnavailableException('Microsoft 365 credentials are not configured on the server.');
    const lockOwner = randomUUID();
    const claimed = await this.prisma.opportunityMailConnection.updateMany({ where: { id: connectionId, enabled: true, OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] }, data: { lockOwner, lockUntil: new Date(now.getTime() + 10 * 60000) } });
    if (!claimed.count) return { busy: true, created: 0, linked: 0, review: 0, scanned: 0, hasMore: Boolean(connection.nextLink) };
    const totals = { created: 0, linked: 0, review: 0, scanned: 0 };
    let hasMore = false;
    try {
      const from = connection.lastScannedAt ? new Date(connection.lastScannedAt.getTime() - 5 * 60000) : await this.firstScanDate(now);
      const through = connection.scanThrough || now;
      const params = new URLSearchParams({ '$filter': `receivedDateTime ge ${from.toISOString()} and receivedDateTime le ${through.toISOString()} and from/emailAddress/address eq '${estimateSender}'`, '$orderby': 'receivedDateTime asc', '$top': '25', '$select': 'id,internetMessageId,subject,receivedDateTime,from,body' });
      let pagePath: string | null = connection.nextLink ? this.graphPath(connection.nextLink) : `/users/${encodeURIComponent(opportunityMailbox)}/messages?${params}`;
      const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
      const match = buildPropertyMatches(properties);
      for (let page = 0; page < maxPages && pagePath; page++) {
        const result: MessagePage = await this.graph.request<MessagePage>(pagePath, { headers: { Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }, signal: AbortSignal.timeout(20000) });
        for (const message of result.value || []) {
          const type = await this.receive(message, match);
          totals.scanned++;
          if (type === 'IMPORTED') totals.created++;
          if (type === 'LINKED') totals.linked++;
          if (type === 'NEEDS_REVIEW') totals.review++;
        }
        const next = result['@odata.nextLink'] || null;
        pagePath = next ? this.graphPath(next) : null;
        const saved = await this.prisma.opportunityMailConnection.updateMany({ where: { id: connectionId, lockOwner }, data: { nextLink: next, scanThrough: next ? through : null, ...(next ? {} : { lastScannedAt: through }) } });
        if (!saved.count) throw new Error('Email sync lease expired.');
        hasMore = Boolean(next);
      }
      await this.prisma.opportunityMailConnection.updateMany({ where: { id: connectionId, lockOwner }, data: { lastSyncAt: now, ...(kind === 'scheduled' ? { lastScheduledSyncAt: now } : {}), lastError: null, lastCreated: totals.created, lastLinked: totals.linked, lastReview: totals.review } });
      return { ...totals, hasMore };
    } catch (error) {
      const message = safeError(error);
      // Expired Graph paging tokens may be retried from the last completed window.
      const reset = error instanceof Error && /Graph request failed \((400|404|410)\)/.test(error.message);
      await this.prisma.opportunityMailConnection.updateMany({ where: { id: connectionId, lockOwner }, data: { lastError: message, ...(reset ? { nextLink: null, scanThrough: null } : {}) } });
      throw new ServiceUnavailableException(message);
    } finally {
      await this.prisma.opportunityMailConnection.updateMany({ where: { id: connectionId, lockOwner }, data: { lockOwner: null, lockUntil: null } });
    }
  }
  async receiveNotification(message: EstimateMessage) {
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
    return this.receive(message, buildPropertyMatches(properties));
  }
  private async attachmentName(message: EstimateMessage, fields: EmailOpportunityFields): Promise<string | undefined> {
    const base = `/users/${encodeURIComponent(opportunityMailbox)}/messages/${encodeURIComponent(message.id)}/attachments`;
    const headers = { Prefer: 'IdType="ImmutableId"' };
    const listing = await this.graph.request<{ value: EstimateAttachment[] }>(`${base}?$select=id,name,contentType,size,isInline`, { headers, signal: AbortSignal.timeout(15000) });
    const pdfs = (listing.value || []).filter(file => file.id && !file.isInline && (file.contentType?.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.name || '')));
    const numbered = pdfs.filter(file => new RegExp(`(?:^|\\D)${fields.estimateNumber}(?:\\D|$)`).test(file.name || ''));
    const matching = numbered.length ? numbered : pdfs.filter(file => /^estimate(?:\b|_)/i.test(file.name || ''));
    if (!matching.length) return undefined;
    if (matching.length !== 1 || (matching[0].size || 0) > 5 * 1024 * 1024) throw new Error('Estimate attachment needs review before its descriptions can be read.');
    const attachment = await this.graph.request<EstimateAttachment>(`${base}/${encodeURIComponent(matching[0].id)}`, { headers, signal: AbortSignal.timeout(15000) });
    if (!attachment.contentBytes || attachment.contentBytes.length > 7 * 1024 * 1024) throw new Error('Estimate PDF contents could not be read.');
    const details = await readEstimatePdf(Buffer.from(attachment.contentBytes, 'base64'), fields.estimateNumber);
    if (!details || fields.estimateAmount === undefined || details.total !== fields.estimateAmount) throw new Error('Estimate PDF number, total or descriptions could not be verified.');
    return details.descriptions.join(' · ').slice(0, 30000);
  }
  private async fillMissingName(message: EstimateMessage, receipt: { id: string; status: string; opportunityId: string | null; parsedFields: Prisma.JsonValue | null }, fields: EmailOpportunityFields) {
    if (receipt.status !== 'IMPORTED' || !receipt.opportunityId) return;
    const row = await this.prisma.opportunity.findFirst({ where: { id: receipt.opportunityId, deletedAt: null, source: 'MICROSOFT_365' }, select: { id: true, name: true } });
    if (!row || row.name?.trim()) return;
    const name = fields.name || await this.attachmentName(message, fields);
    if (!name) return;
    // Only fill a missing imported name. Status, amounts and user-written names
    // remain protected when a notification is delivered again.
    await this.prisma.$transaction(async tx => {
      const changed = await tx.opportunity.updateMany({ where: { id: row.id, deletedAt: null, source: 'MICROSOFT_365', OR: [{ name: null }, { name: '' }] }, data: { name } });
      if (changed.count) {
        const previous = receipt.parsedFields && typeof receipt.parsedFields === 'object' && !Array.isArray(receipt.parsedFields) ? receipt.parsedFields : {};
        await tx.opportunityEmailReceipt.update({ where: { id: receipt.id }, data: { parsedFields: { ...previous, name } } });
      }
    });
  }
  private async receive(message: EstimateMessage, match: ReturnType<typeof buildPropertyMatches>) {
    if (!message.id || !message.receivedDateTime) throw new Error('Missing Microsoft message identity.');
    const parsed = parseEstimateEmail(message);
    if (!parsed) return 'IGNORED';
    const existing = await this.prisma.opportunityEmailReceipt.findUnique({ where: { mailbox_messageId: identity(message.id) } });
    if (existing) { if (!parsed.reason) await this.fillMissingName(message, existing, parsed.fields); return 'EXISTING'; }
    if (!parsed.reason && !parsed.fields.name) parsed.fields.name = await this.attachmentName(message, parsed.fields);
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await this.receiveOnce(message, match, parsed); }
      catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'P2002' && await this.prisma.opportunityEmailReceipt.findUnique({ where: { mailbox_messageId: identity(message.id) } })) return 'EXISTING';
        if (code !== 'P2034' || attempt === 2) throw error;
      }
    }
    throw new Error('Email transaction could not be completed.');
  }
  private async receiveOnce(message: EstimateMessage, match: ReturnType<typeof buildPropertyMatches>, parsed: NonNullable<ReturnType<typeof parseEstimateEmail>>) {
    return this.prisma.$transaction(async tx => {
      const key = identity(message.id);
      if (await tx.opportunityEmailReceipt.findUnique({ where: { mailbox_messageId: key } })) return 'EXISTING';
      const { fields } = parsed;
      const receivedAt = new Date(message.receivedDateTime);
      const propertyId = fields.propertyName ? match([fields.propertyName]) : null;
      const candidates = fields.propertyName ? (await tx.opportunity.findMany({ where: { estimateNumber: fields.estimateNumber }, select: { id: true, propertyId: true, propertyName: true, linkedPropertyName: true, deletedAt: true, name: true } })).filter(row => this.sameProperty(row, fields.propertyName!, propertyId)) : [];
      let reason = parsed.reason;
      if (!reason && candidates.length > 1) reason = 'Several existing opportunities match this estimate and property. Review before linking.';
      const status = reason ? 'NEEDS_REVIEW' : candidates[0]?.deletedAt ? 'IGNORED_DELETED' : candidates.length === 1 ? 'LINKED' : 'IMPORTED';
      let opportunityId = candidates.length === 1 ? candidates[0].id : null;
      let revisedDescription: string | null = null;
      if (status === 'IMPORTED') {
        const created = await tx.opportunity.create({ data: { ...normalizeOpportunity(fields), propertyName: fields.propertyName!, propertyId, source: 'MICROSOFT_365', sourceRecordId: emailIdentity(message), sourceMailbox: opportunityMailbox, receivedAt: new Date(message.receivedDateTime), sourceMetadata: { subject: message.subject || '', internetMessageId: message.internetMessageId || null } } as Prisma.OpportunityUncheckedCreateInput, select: { id: true } });
        opportunityId = created.id;
      } else if (status === 'LINKED' && fields.name) {
        const candidate = candidates[0];
        const prior = await tx.opportunityEmailReceipt.findMany({
          where: { opportunityId: candidate.id, mailbox: opportunityMailbox, estimateNumber: fields.estimateNumber, status: { in: ['IMPORTED', 'LINKED'] } },
          orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
          select: { receivedAt: true, parsedFields: true },
        });
        const incoming = descriptionKey(fields.name);
        const previous = prior.map(receipt => emailDescription(receipt.parsedFields)).find(name => descriptionKey(name));
        if (prior.length && prior[0].receivedAt < receivedAt && incoming && incoming !== descriptionKey(previous) && incoming !== descriptionKey(candidate.name)) {
          const changed = await tx.opportunity.updateMany({
            where: { id: candidate.id, deletedAt: null },
            data: { name: fields.name },
          });
          if (changed.count) revisedDescription = fields.name;
        }
      }
      await tx.opportunityEmailReceipt.create({ data: { ...key, subject: (message.subject || '').slice(0, 1000), receivedAt, estimateNumber: fields.estimateNumber, propertyName: fields.propertyName || null, status, reason, parsedFields: fields, bodyText: parsed.text.slice(0, 30000), opportunityId, revisedDescription } });
      return status;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10000 });
  }
}
