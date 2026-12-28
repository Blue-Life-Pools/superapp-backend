import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { allocateConsumption, distributeInteger } from './consumption-allocation';
import { ConsumptionChemicalDto, ConsumptionImportDto, ConsumptionReferenceDto, CreateChemicalFollowUpCommentDto, SolveChemicalFollowUpDto, UpdateChemicalFollowUpCommentDto, UpdateConsumptionPeriodDto, UpdateConsumptionChemicalsDto, UpdateConsumptionTechnicianDto, UpdateConsumptionWaterBodiesDto } from './dto/chemical-consumption.dto';
import type { AuthenticatedUser } from '../auth/auth.service';
import { historicalChemicals, historicalRange, matchConsumptionHistory } from './consumption-history';
import type { HistoryProperty } from './consumption-history.types';
import { companyConsumptionReport, globalCompanyConsumptionReport, companyMaximumBaseProperties } from './consumption-company-report';
import { matchConsumptionProperties } from './consumption-property-matching';
import { consolidateSkimmerLocations } from './consumption-location-consolidation';
import { productKey, unitKey } from './consumption-products';
import { leakMarkerOff, leakMarkerOn, leakReviewForMonth, leakReviewTags } from './consumption-leak-review';

const propertySelect = { id: true, name: true, code: true, lifecycleStatus: true, updatedAt: true, waterBodies: true, chemicalFollowUpResolvedAt: true, chemicalFollowUpResolution: true } as const;
const nameKey = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const totalChemicalCost = (chemicals: ReadonlyArray<{ cost: number }>) => chemicals.reduce((sum, chemical) => sum + chemical.cost, 0);
const chemicalCostPercent = (totalCost: number, monthlyFee: number | null) => monthlyFee && monthlyFee > 0 ? totalCost / monthlyFee * 100 : null;
const leakNoteSelect = { propertyId: true, tags: true, occurredAt: true } as const;
const leakNoteOrder = [{ createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.ChemicalFollowUpCommentOrderByWithRelationInput[];

function technicianCoverage(chemicals: ConsumptionChemicalDto[]) {
  const coverage = new Map<string, { quantity: number; assigned: number }>();
  for (const chemical of chemicals) {
    const key = `${productKey(chemical.name)}|${unitKey(chemical.unit)}`;
    const totals = coverage.get(key) ?? { quantity: 0, assigned: 0 };
    totals.quantity += chemical.quantity;
    totals.assigned += (chemical.technicians ?? []).reduce((sum, usage) => sum + (usage.name.trim() ? usage.quantity : 0), 0);
    coverage.set(key, totals);
  }
  return coverage;
}

@Injectable()
export class ChemicalConsumptionService {
  constructor(private readonly prisma: PrismaService) {}
  private historyCache?: { expiresAt: number; data: HistoryProperty[] };
  private async readHistory() {
    if (this.historyCache && this.historyCache.expiresAt > Date.now()) return this.historyCache.data;
    const rows = await this.prisma.chemicalConsumptionHistory.findMany({ where: { sourceYear: 2025 }, select: { code: true, name: true, chemicals: true, factors: true } });
    const data = rows as unknown as HistoryProperty[];
    this.historyCache = { expiresAt: Date.now() + 300000, data };
    return data;
  }
  private validMonth(month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('Choose a valid month.');
  }
  async companyReport(month: string) {
    const global = month === 'global';
    if (!global) this.validMonth(month);
    const active = { deletedAt: null, lifecycleStatus: { not: 'INACTIVE' } };
    const [properties, periods, archive, available, maximums] = await Promise.all([
      this.prisma.property.findMany({ where: active, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
      this.prisma.chemicalConsumptionPeriod.findMany({ where: { ...(global ? {} : { month }), sourceName: { not: null }, property: active }, select: { propertyId: true, month: true, sourceName: true, chemicals: true } }),
      this.readHistory(),
      this.prisma.chemicalConsumptionPeriod.findMany({ where: { sourceName: { not: null }, property: active }, select: { month: true }, distinct: ['month'], orderBy: { month: 'desc' } }),
      this.prisma.chemicalConsumptionMaximum.findMany({ select: { propertyCode: true, propertyName: true, chemicalName: true, unit: true, maximum: true, recordedMonths: true, excludedMonths: true, sourceName: true } }),
    ]);
    const report = global
      ? globalCompanyConsumptionReport(properties, periods as unknown as Parameters<typeof globalCompanyConsumptionReport>[1], archive, { basePropertyCount: companyMaximumBaseProperties }, maximums)
      : companyConsumptionReport(month, properties, periods as unknown as Parameters<typeof companyConsumptionReport>[2], archive, { basePropertyCount: companyMaximumBaseProperties }, maximums);
    return { ...report, availableMonths: available.map((period) => period.month) };
  }
  async list(month: string) {
    const allMonths = month === 'all';
    if (!allMonths) this.validMonth(month);
    const year = month.slice(0, 4);
    const [properties, periods, allPeriods, archive] = await Promise.all([
      this.prisma.property.findMany({ where: { deletedAt: null }, select: propertySelect, orderBy: { name: 'asc' } }),
      this.prisma.chemicalConsumptionPeriod.findMany({ where: { ...(allMonths ? {} : { month }), property: { deletedAt: null } }, include: { property: { select: propertySelect } }, orderBy: [{ month: 'desc' }, { propertyId: 'asc' }] }),
      this.prisma.chemicalConsumptionPeriod.findMany({ where: { ...(allMonths ? {} : { month: { startsWith: `${year}-` } }), sourceName: { not: null }, property: { deletedAt: null } }, include: { property: { select: propertySelect } }, orderBy: [{ propertyId: 'asc' }, { month: 'asc' }] }),
      this.readHistory(),
    ]);
    const history = matchConsumptionHistory(properties, archive as unknown as HistoryProperty[]);
    const combined: any[] = periods.map((period) => {
      const archived = history.get(period.propertyId);
      return !period.sourceName && archived && historicalChemicals(archived, period.month)
        ? { ...period, chemicals: historicalChemicals(archived, period.month), sourceName: 'Skimmer history 2025', historicalOnly: true }
        : period;
    });
    const existingPeriods = new Set(combined.map((period) => `${period.propertyId}|${period.month}`));
    const historicalMonths = allMonths ? Array.from({ length: 12 }, (_, index) => `2025-${String(index + 1).padStart(2, '0')}`) : [month];
    for (const property of properties) {
      const archived = history.get(property.id);
      if (!archived) continue;
      for (const historicalMonth of historicalMonths) {
        if (existingPeriods.has(`${property.id}|${historicalMonth}`)) continue;
        const chemicals = historicalChemicals(archived, historicalMonth);
        if (chemicals) combined.push({ propertyId: property.id, property, month: historicalMonth, chemicals, sourceName: 'Skimmer history 2025', historicalOnly: true, monthlyFee: null, feeSource: null, budgetPercent: null, references: [], seasonFactor: 1 });
      }
    }
    combined.sort((a, b) => b.month.localeCompare(a.month) || a.propertyId.localeCompare(b.propertyId));
    const presentedPeriods = combined.map((period) => this.present(period, history.get(period.propertyId)));
    const overconsumptionMonthCounts = new Map<string, number>();
    for (const period of presentedPeriods) {
      if (period.sourceName && (period.costPercent ?? 0) > 20) {
        overconsumptionMonthCounts.set(period.propertyId, (overconsumptionMonthCounts.get(period.propertyId) ?? 0) + 1);
      }
    }
    if (!allMonths && overconsumptionMonthCounts.size > 0) {
      const otherPeriods = await this.prisma.chemicalConsumptionPeriod.findMany({
        where: { month: { not: month }, propertyId: { in: [...overconsumptionMonthCounts.keys()] }, monthlyFee: { gt: 0 } },
        select: { propertyId: true, month: true, sourceName: true, chemicals: true, monthlyFee: true },
      });
      for (const period of otherPeriods) {
        const archived = history.get(period.propertyId);
        const chemicals = period.sourceName
          ? period.chemicals as unknown as ConsumptionChemicalDto[]
          : archived && historicalChemicals(archived, period.month);
        if (chemicals && (chemicalCostPercent(totalChemicalCost(chemicals), Number(period.monthlyFee)) ?? 0) > 20) {
          overconsumptionMonthCounts.set(period.propertyId, overconsumptionMonthCounts.get(period.propertyId)! + 1);
        }
      }
    }
    const recurring = new Map<string, { propertyId: string; propertyName: string; entries: Array<{ month: string; chemicalName: string; unit: string; quantity: number; threshold: number; excessPercent: number }> }>();
    for (const period of allPeriods) {
      const presented = this.present(period, history.get(period.propertyId));
      for (const chemical of presented.chemicals.filter((item: any) => item.status === 'HIGH' && item.expectedMax != null)) {
        const item = recurring.get(period.propertyId) || { propertyId: period.propertyId, propertyName: period.property.name, entries: [] };
        item.entries.push({ month: period.month, chemicalName: chemical.name, unit: chemical.unit, quantity: chemical.quantity, threshold: chemical.expectedMax, excessPercent: chemical.excessPercent ?? 0 });
        recurring.set(period.propertyId, item);
      }
    }
    const resolvedAt = Object.fromEntries(properties.map((property) => [property.id, property.chemicalFollowUpResolvedAt]));
    const recurringOverconsumption = [...recurring.values()].map((item) => {
      const resolutionDate = resolvedAt[item.propertyId];
      const resolved = Boolean(resolutionDate) && !item.entries.some((entry) => entry.month > resolutionDate!.toISOString().slice(0, 7));
      return { ...item, months: new Set(item.entries.map((entry) => entry.month)).size, resolved };
    }).filter((item) => item.months > 1).sort((a, b) => Number(a.resolved) - Number(b.resolved) || b.months - a.months || b.entries.length - a.entries.length || a.propertyName.localeCompare(b.propertyName));
    const followUpModel = (this.prisma as any).chemicalFollowUpComment;
    const overconsumptionPropertyIds = [...overconsumptionMonthCounts.keys()];
    const [followUps, leakFollowUps] = await Promise.all([
      followUpModel?.groupBy ? followUpModel.groupBy({ by: ['propertyId'], _count: { _all: true } }) : [],
      !allMonths && overconsumptionPropertyIds.length && followUpModel?.findMany
        ? this.prisma.chemicalFollowUpComment.findMany({
          where: { propertyId: { in: overconsumptionPropertyIds }, tags: { hasSome: leakReviewTags } },
          select: leakNoteSelect,
          orderBy: leakNoteOrder,
        })
        : [],
    ]);
    const followUpCounts = Object.fromEntries(followUps.map((item) => [item.propertyId, item._count._all]));
    const leakNotesByProperty = new Map<string, typeof leakFollowUps>();
    for (const note of leakFollowUps) {
      const notes = leakNotesByProperty.get(note.propertyId) ?? [];
      notes.push(note);
      leakNotesByProperty.set(note.propertyId, notes);
    }
    const leakReviews = [...leakNotesByProperty].map(([id, notes]) => [id, leakReviewForMonth(notes, month)] as const);
    return { properties, periods: presentedPeriods, overconsumptionMonthCounts: Object.fromEntries(overconsumptionMonthCounts), recurringOverconsumption: recurringOverconsumption.map((item) => ({ ...item, followUpCount: followUpCounts[item.propertyId] || 0 })), followUpCounts, leakFollowUpPropertyIds: leakReviews.filter(([, review]) => review.marked).map(([id]) => id), leakHistoryMonths: Object.fromEntries(leakReviews.map(([id, review]) => [id, review.months])), history: { year: 2025, matchedProperties: history.size, unmatchedProperties: properties.length - history.size, preliminary: true } };
  }

  async setLeakMarker(propertyId: string, month: string, marked: boolean, user?: AuthenticatedUser) {
    this.validMonth(month);
    return this.prisma.$transaction(async (tx) => {
      await tx.property.findUniqueOrThrow({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
      const notes = await tx.chemicalFollowUpComment.findMany({
        where: { propertyId, tags: { hasSome: leakReviewTags } },
        select: leakNoteSelect,
        orderBy: leakNoteOrder,
      });
      const review = leakReviewForMonth(notes, month);
      if (review.marked === marked) return { ...review, changed: false };
      await tx.chemicalFollowUpComment.create({
        data: {
          propertyId,
          authorId: user?.id || null,
          authorName: user?.name || 'Unknown user',
          body: `Leak marker ${marked ? 'added' : 'removed'} for ${month}.`,
          tags: [marked ? leakMarkerOn : leakMarkerOff, month],
        },
      });
      return { ...review, marked, changed: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async listFollowUp(propertyId: string) {
    await this.prisma.property.findUniqueOrThrow({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
    return this.prisma.chemicalFollowUpComment.findMany({ where: { propertyId }, orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }] });
  }

  async createFollowUp(propertyId: string, data: CreateChemicalFollowUpCommentDto, user?: AuthenticatedUser) {
    await this.prisma.property.findUniqueOrThrow({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
    const body = data.body.trim();
    if (!body) throw new BadRequestException('Write a follow-up comment.');
    const tags = [...new Set((data.tags || []).map((tag) => tag.trim().replace(/^@/, '')).filter(Boolean))];
    return this.prisma.chemicalFollowUpComment.create({ data: { propertyId, authorId: user?.id || null, authorName: user?.name || 'Unknown user', body, tags, occurredAt: data.occurredAt ? new Date(`${data.occurredAt}T12:00:00`) : undefined } });
  }

  async solveFollowUp(propertyId: string, data: SolveChemicalFollowUpDto, user?: AuthenticatedUser) {
    const solution = data.solution.trim();
    if (!solution) throw new BadRequestException('Write the solution before marking this property as solved.');
    await this.prisma.property.findUniqueOrThrow({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
    const now = new Date();
    return this.prisma.$transaction(async (transaction) => {
      await transaction.property.update({ where: { id: propertyId }, data: { chemicalFollowUpResolvedAt: now, chemicalFollowUpResolvedById: user?.id || null, chemicalFollowUpResolution: solution } });
      return transaction.chemicalFollowUpComment.create({ data: { propertyId, authorId: user?.id || null, authorName: user?.name || 'Unknown user', body: solution, tags: ['solved'], occurredAt: now } });
    });
  }

  async updateFollowUp(propertyId: string, commentId: string, data: UpdateChemicalFollowUpCommentDto) {
    const current = await this.prisma.chemicalFollowUpComment.findFirstOrThrow({ where: { id: commentId, propertyId } });
    const body = data.body === undefined ? current.body : data.body.trim();
    if (!body) throw new BadRequestException('Write a follow-up comment.');
    const tags = data.tags === undefined ? current.tags : [...new Set(data.tags.map((tag) => tag.trim().replace(/^@/, '')).filter(Boolean))];
    return this.prisma.chemicalFollowUpComment.update({ where: { id: commentId }, data: { body, tags, occurredAt: data.occurredAt ? new Date(`${data.occurredAt}T12:00:00`) : undefined } });
  }
  private present(period: any, history?: HistoryProperty) {
    const chemicals = period.chemicals as ConsumptionChemicalDto[];
    const references = period.references as ConsumptionReferenceDto[];
    const totalCost = totalChemicalCost(chemicals);
    const monthlyFee = period.monthlyFee === null ? null : Number(period.monthlyFee);
    const allocation = allocateConsumption(period.property.waterBodies, monthlyFee, totalCost);
    const alerts = chemicals.map((chemical) => {
      const reference = references.find((item) => nameKey(item.name) === nameKey(chemical.name) && item.unit.toLowerCase() === chemical.unit.toLowerCase());
      const manual = reference && (reference.min !== undefined || reference.max !== undefined);
      const historical = manual ? null : historicalRange(history, chemical.name, chemical.unit, period.month);
      const min = manual ? reference.min === undefined ? null : reference.min * period.seasonFactor : historical?.expectedMin ?? null;
      const max = manual ? reference.max === undefined ? null : reference.max * period.seasonFactor : historical?.expectedMax ?? null;
      return { ...chemical, ...historical, referenceSource: manual ? 'MANUAL' : historical ? 'HISTORY_2025' : null, expectedMin: min, expectedMax: max, excessQuantity: max !== null ? Math.max(0, chemical.quantity - max) : null, excessPercent: max !== null && max > 0 ? Math.max(0, (chemical.quantity / max - 1) * 100) : null, status: min === null && max === null ? 'NO_REFERENCE' : max !== null && chemical.quantity > max ? 'HIGH' : min !== null && chemical.quantity < min ? 'LOW' : 'IN_RANGE' };
    });
    const budget = monthlyFee === null || period.budgetPercent === null ? null : monthlyFee * period.budgetPercent / 100;
    const allocatedBodies = allocation.bodies.map((body, index) => {
      const assigned = chemicals.map((chemical) => ({ ...chemical, quantity: distributeInteger(Math.round(chemical.quantity * 10000), allocation.bodies.map((item) => item.share))[index] / 10000, cost: distributeInteger(Math.round(chemical.cost * 100), allocation.bodies.map((item) => item.share))[index] / 100 }));
      const chemicalCost = Math.round(assigned.reduce((sum, item) => sum + item.cost, 0) * 100) / 100;
      return { ...body, chemicals: assigned, chemicalCost, costPercent: body.monthlyFee && body.monthlyFee > 0 ? chemicalCost / body.monthlyFee * 100 : null };
    });
    return { ...period, property: undefined, monthlyFee, totalCost: Math.round(totalCost * 100) / 100, costPercent: chemicalCostPercent(totalCost, monthlyFee), budget, overBudget: budget !== null && totalCost > budget, chemicals: alerts, allocation: { ...allocation, bodies: allocatedBodies } };
  }
  async preview(data: ConsumptionImportDto) {
    this.validMonth(data.month);
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true, code: true, addressLine1: true, city: true, state: true } });
    const periods = await this.prisma.chemicalConsumptionPeriod.findMany({ where: { month: data.month }, select: { propertyId: true, sourceName: true, feeSource: true } });
    const entries = data.rows.map((row) => ({ row, matches: matchConsumptionProperties(properties, row) }));
    const locations = /\.pdf$/i.test(data.sourceName.trim()) ? consolidateSkimmerLocations(entries, properties) : entries;
    return locations.map(({ row, matches }) => {
      const property = matches.length === 1 ? matches[0] : null;
      const previous = periods.find((period) => period.propertyId === property?.id);
      return { ...row, matchedProperty: property, status: !property ? matches.length > 1 ? 'AMBIGUOUS' : 'UNMATCHED' : 'MATCHED', existing: Boolean(previous && ((row.chemicals !== undefined && previous.sourceName) || (row.monthlyFee !== undefined && previous.feeSource))) };
    });
  }
  async import(data: ConsumptionImportDto) {
    const preview = await this.preview(data);
    const accepted = preview.filter((row) => row.matchedProperty && (!row.existing || data.replace));
    if (new Set(accepted.map((row) => row.matchedProperty!.id)).size !== accepted.length) throw new BadRequestException('The import contains more than one total for the same property. Combine those rows before importing.');
    await this.prisma.$transaction(async (tx) => {
      const chemicalRows = accepted.filter((row) => row.chemicals !== undefined);
      if (chemicalRows.length) {
        const stored = await tx.chemicalConsumptionPeriod.findMany({
          where: { month: data.month, propertyId: { in: chemicalRows.map((row) => row.matchedProperty!.id) } },
          select: { propertyId: true, sourceName: true, chemicals: true },
        });
        const previous = new Map(stored.map((period) => [period.propertyId, period]));
        for (const row of chemicalRows) {
          const period = previous.get(row.matchedProperty!.id);
          if (!period?.sourceName || !Array.isArray(period.chemicals)) continue;
          if (!data.replace) throw new BadRequestException('Chemical consumption changed while the import was open. Refresh the preview and try again.');
          const before = technicianCoverage(period.chemicals as unknown as ConsumptionChemicalDto[]);
          const incoming = technicianCoverage(row.chemicals!);
          const losesDetail = [...before].some(([key, prior]) => {
            const next = incoming.get(key);
            if (!next) return !incoming.size && prior.assigned > .0001;
            return next.quantity - next.assigned > .0001 && prior.assigned - next.assigned > .0001;
          });
          if (losesDetail) throw new BadRequestException(`${row.matchedProperty!.name}: this import would remove recorded technician detail. Choose the detailed Skimmer report and try again.`);
        }
      }
      for (const row of accepted) {
        const propertyId = row.matchedProperty!.id;
        const values = { ...(row.monthlyFee === undefined ? {} : { monthlyFee: row.monthlyFee, feeSource: data.sourceName }), ...(row.chemicals === undefined ? {} : { chemicals: row.chemicals as unknown as Prisma.InputJsonValue, sourceName: data.sourceName }) };
        await tx.chemicalConsumptionPeriod.upsert({ where: { propertyId_month: { propertyId, month: data.month } }, update: values, create: { propertyId, month: data.month, ...values } });
      }
    }, { timeout: 60000, maxWait: 10000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return { imported: accepted.length, skipped: preview.length - accepted.length };
  }
  async update(propertyId: string, month: string, data: UpdateConsumptionPeriodDto) {
    this.validMonth(month);
    if (data.references.some((reference) => reference.min !== undefined && reference.max !== undefined && reference.min > reference.max)) throw new BadRequestException('Minimum consumption cannot exceed maximum consumption.');
    const property = await this.prisma.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: propertySelect });
    if (!property) throw new NotFoundException('Property not found.');
    const values = { monthlyFee: data.monthlyFee, feeSource: 'MANUAL', budgetPercent: data.budgetPercent ?? null, seasonFactor: data.seasonFactor, references: data.references as unknown as Prisma.InputJsonValue };
    const period = await this.prisma.chemicalConsumptionPeriod.upsert({ where: { propertyId_month: { propertyId, month } }, create: { propertyId, month, ...values }, update: values, include: { property: { select: propertySelect } } });
    return this.presentStoredPeriod(period);
  }

  private async presentStoredPeriod(period: any) {
    const [properties, archive] = await Promise.all([
      this.prisma.property.findMany({ where: { deletedAt: null }, select: { id: true, name: true, code: true } }),
      this.readHistory(),
    ]);
    const history = matchConsumptionHistory(properties, archive as unknown as HistoryProperty[]).get(period.propertyId);
    const archived = history && !period.sourceName && historicalChemicals(history, period.month);
    return this.present(archived ? { ...period, chemicals: archived, sourceName: 'Skimmer history 2025', historicalOnly: true } : period, history);
  }

  async updateChemicals(propertyId: string, month: string, data: UpdateConsumptionChemicalsDto) {
    this.validMonth(month);
    const property = await this.prisma.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
    if (!property) throw new NotFoundException('Property not found.');
    const keys = new Set<string>();
    for (const chemical of data.chemicals) {
      if (!chemical.name.trim() || !chemical.unit.trim()) throw new BadRequestException('Chemical name and unit are required.');
      const key = `${chemical.name.trim().toLowerCase()}|${chemical.unit.trim().toLowerCase()}`;
      if (keys.has(key)) throw new BadRequestException('Combine duplicate chemicals with the same unit before saving.');
      keys.add(key);
      const usage = chemical.technicians ?? [];
      if (usage.some((entry) => !entry.name.trim())) throw new BadRequestException('Each usage entry needs a technician name.');
      if (usage.reduce((sum, entry) => sum + entry.quantity, 0) > chemical.quantity + .0001) throw new BadRequestException(`${chemical.name}: technician quantities exceed the chemical total.`);
      if (usage.reduce((sum, entry) => sum + entry.cost, 0) > chemical.cost + .01) throw new BadRequestException(`${chemical.name}: technician costs exceed the chemical total.`);
    }
    const existing = await this.prisma.chemicalConsumptionPeriod.findUnique({ where: { propertyId_month: { propertyId, month } }, select: { sourceName: true } });
    const values = { chemicals: data.chemicals as unknown as Prisma.InputJsonValue, sourceName: existing?.sourceName || 'Manual chemical entry', ...(data.monthlyFee === undefined ? {} : { monthlyFee: data.monthlyFee, feeSource: 'MANUAL' }) };
    const period = await this.prisma.chemicalConsumptionPeriod.upsert({ where: { propertyId_month: { propertyId, month } }, create: { propertyId, month, ...values }, update: values, include: { property: { select: propertySelect } } });
    return this.presentStoredPeriod(period);
  }

  async updateTechnician(propertyId: string, month: string, data: UpdateConsumptionTechnicianDto) {
    this.validMonth(month);
    const property = await this.prisma.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
    if (!property) throw new NotFoundException('Property not found.');
    const technicianOverride = data.technicianOverride?.trim() || null;
    const period = await this.prisma.chemicalConsumptionPeriod.upsert({ where: { propertyId_month: { propertyId, month } }, create: { propertyId, month, technicianOverride }, update: { technicianOverride }, include: { property: { select: propertySelect } } });
    return this.presentStoredPeriod(period);
  }

  async updateWaterBodies(propertyId: string, data: UpdateConsumptionWaterBodiesDto) {
    await this.prisma.$transaction(async (tx) => {
      const property = await tx.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: { id: true, waterBodies: { select: { id: true } } } });
      if (!property) throw new NotFoundException('Property not found.');
      const ids = data.waterBodies.flatMap((body) => body.id ? [body.id] : []);
      if (ids.length !== new Set(ids).size) throw new BadRequestException('A water body was included more than once.');
      if (ids.some((id) => !property.waterBodies.some((body) => body.id === id))) throw new BadRequestException('A water body does not belong to this property.');
      for (const body of data.waterBodies) {
        if (!body.name.trim()) throw new BadRequestException('Water body name is required.');
        const values = { name: body.name.trim(), type: body.type, size: body.size ?? null, gallons: body.gallons ?? null, technicianName: body.technicianName?.trim() || null, ...(body.active === undefined ? {} : { active: body.active }) };
        if (body.id) await tx.waterBody.update({ where: { id: body.id }, data: values });
        else await tx.waterBody.create({ data: { propertyId, ...values } });
      }
    });
    return this.prisma.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: propertySelect });
  }
}
