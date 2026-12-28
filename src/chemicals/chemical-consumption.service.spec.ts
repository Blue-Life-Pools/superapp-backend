import { ChemicalConsumptionService } from './chemical-consumption.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ConsumptionProperty } from './consumption-property-matching';

describe('Monthly leak marker changes', () => {
  it('records removal and reactivation without changing the original note', async () => {
    const historical = { propertyId: 'pool', tags: ['leak', '2026-11'], occurredAt: new Date('2026-11-18T12:00Z') };
    const notes = [historical];
    const create = jest.fn(async ({ data }) => { notes.push({ ...data, occurredAt: new Date() }); });
    const tx = {
      property: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'pool' }) },
      chemicalFollowUpComment: { findMany: jest.fn().mockResolvedValue(notes), create },
    };
    const prisma = { $transaction: jest.fn(async (run) => run(tx)) };
    const service = new ChemicalConsumptionService(prisma as unknown as PrismaService);

    await expect(service.setLeakMarker('pool', '2026-12', false)).resolves.toEqual({
      changed: true, marked: false, months: ['2026-11'],
    });
    await expect(service.setLeakMarker('pool', '2026-12', false)).resolves.toMatchObject({ changed: false });
    await expect(service.setLeakMarker('pool', '2026-12', true)).resolves.toMatchObject({ changed: true, marked: true });
    expect(create.mock.calls.map(([{ data }]) => data.tags)).toEqual([
      ['leak-marker-off', '2026-12'], ['leak-marker-on', '2026-12'],
    ]);
    expect(notes[0]).toEqual(historical);
  });
});

describe('Skimmer service locations', () => {
  const home = { id: 'home', name: 'Sample Community', code: null, addressLine1: '100 Main St' };
  const other = { id: 'other', name: 'Sample Community East', code: null, addressLine1: '200 Main St' };
  const location = (addressLine1: string, name: string, quantity: number, date: string) => ({
    propertyName: home.name,
    addressLine1,
    chemicals: [{
      name, unit: 'GAL', quantity, cost: quantity * 2,
      technicians: [{ name: 'Sample Technician', quantity, cost: quantity * 2, serviceDates: [date] }],
    }],
  });
  const rows = [
    location('100 Main St', 'Liquid', 5, '2026-11-01'),
    location('200 Main St', 'Liquid Chlorine', 3, '2026-11-02'),
  ];
  const report = { month: '2026-11', sourceName: 'skimmer.pdf', rows };

  function setup(properties: ConsumptionProperty[] = [home]) {
    const period = { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() };
    const prisma = {
      property: { findMany: jest.fn().mockResolvedValue(properties) },
      chemicalConsumptionPeriod: period,
      $transaction: jest.fn().mockImplementation(async (run) => run({ chemicalConsumptionPeriod: period })),
    };
    return { service: new ChemicalConsumptionService(prisma as unknown as PrismaService), period };
  }

  it('combines distinct addresses under one Home record and saves one monthly total', async () => {
    const { service, period } = setup([{ ...home, addressLine1: null }]);
    const preview = await service.preview(report);
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({ propertyId: home.id, status: 'MATCHED', chemicals: [{
      name: 'Liquid', unit: 'GAL', quantity: 8, cost: 16,
      technicians: [{ name: 'Sample Technician', quantity: 8, cost: 16, serviceDates: ['2026-11-01', '2026-11-02'] }],
    }] });
    await expect(service.import(report)).resolves.toEqual({ imported: 1, skipped: 0 });
    expect(period.upsert).toHaveBeenCalledTimes(1);
    expect(period.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { propertyId_month: { month: report.month, propertyId: home.id } },
      update: { sourceName: report.sourceName, chemicals: preview[0].chemicals },
    }));
  });

  it('keeps different Home matches and copies of the same address separate', async () => {
    const { service } = setup([home, other]);
    expect((await service.preview(report)).map((row) => row.matchedProperty?.id)).toEqual(['home', 'other']);
    const sameAddress = { ...report, rows: [rows[0], { ...rows[1], addressLine1: '100 Main Street' }] };
    await expect(service.import(sameAddress)).rejects.toThrow('more than one total for the same property');
  });
});

describe('Skimmer replacement imports', () => {
  const month = '2026-10';
  const property = { id: 'property', name: 'Example Pool', code: 'EXAMPLE' };
  const dosage = (name: string, quantity: number, assigned: number) => ({
    name, unit: 'gal', quantity, cost: quantity * 2,
    ...(assigned ? { technicians: [{ name: 'Sample Technician', quantity: assigned, cost: assigned * 2 }] } : {}),
  });
  function setup() {
    const previous = { propertyId: property.id, sourceName: 'detailed.pdf', chemicals: [dosage('Liquid Chlorine', 10, 10)] };
    const chemicalConsumptionPeriod = { findMany: jest.fn().mockResolvedValue([previous]), upsert: jest.fn().mockResolvedValue(previous) };
    const prisma = {
      chemicalConsumptionPeriod,
      property: { findMany: jest.fn().mockResolvedValue([property]) },
      $transaction: jest.fn().mockImplementation(async (run) => run({ chemicalConsumptionPeriod })),
    };
    const service = new ChemicalConsumptionService(prisma as unknown as PrismaService);
    return { chemicalConsumptionPeriod, service };
  }
  const replacement = (quantity: number, assigned: number) => ({
    month, sourceName: 'replacement.pdf', replace: true,
    rows: [{ propertyName: property.name, code: property.code, chemicals: [dosage('Liquid', quantity, assigned)] }],
  });

  it('rejects a partial replacement even when the chemical uses a different label', async () => {
    const { chemicalConsumptionPeriod, service } = setup();
    await expect(service.import(replacement(10, 4))).rejects.toThrow('Example Pool: this import would remove recorded technician detail.');
    expect(chemicalConsumptionPeriod.upsert).not.toHaveBeenCalled();
  });

  it('accepts a fully attributed correction with lower consumption', async () => {
    const { chemicalConsumptionPeriod, service } = setup();
    await expect(service.import(replacement(7, 7))).resolves.toEqual({ imported: 1, skipped: 0 });
    expect(chemicalConsumptionPeriod.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('Home consumption history periods', () => {
  const property = { id: 'property', name: 'Example Pool', code: 'EXAMPLE', waterBodies: [], chemicalFollowUpResolvedAt: null };
  const period = (month: string, quantity = 12, maximum = 10, sourceName: string | null = 'skimmer.pdf') => ({
    propertyId: property.id, property, month, sourceName, feeSource: null,
    chemicals: [{ name: 'Liquid Chlorine', unit: 'gal', quantity, cost: 24 }],
    references: [{ name: 'Liquid Chlorine', unit: 'gal', max: maximum }],
    monthlyFee: null as number | null, seasonFactor: 1, budgetPercent: null,
  });
  function setup(periods = [period('2026-09'), period('2026-10', 12, 20)], history: unknown[] = []) {
    const prisma = {
      property: { findMany: jest.fn().mockResolvedValue([property]) },
      chemicalFollowUpComment: { findMany: jest.fn().mockResolvedValue([]) },
      chemicalConsumptionHistory: { findMany: jest.fn().mockResolvedValue(history) },
      chemicalConsumptionPeriod: { findMany: jest.fn().mockImplementation(async ({ where }) => periods.filter((row) => {
        const month = where.month;
        if (typeof month === 'string' && row.month !== month) return false;
        if (typeof month === 'object' && month.startsWith && !row.month.startsWith(month.startsWith)) return false;
        if (typeof month === 'object' && month.not === row.month) return false;
        if (where.propertyId && !where.propertyId.in.includes(row.propertyId)) return false;
        if (where.monthlyFee && (row.monthlyFee ?? 0) <= where.monthlyFee.gt) return false;
        return !where.sourceName || row.sourceName !== null;
      })) },
    };
    return { prisma, service: new ChemicalConsumptionService(prisma as unknown as PrismaService) };
  }

  it('includes all stored months and keeps each monthly reference and alert', async () => {
    const { service, prisma } = setup([period('2024-01'), period('2026-09'), period('2026-10', 12, 20)]);
    const result = await service.list('all');
    expect(result.periods.map((row) => row.month)).toEqual(['2026-10', '2026-09', '2024-01']);
    expect(result.periods.map((row) => [row.chemicals[0].quantity, row.chemicals[0].expectedMax, row.chemicals[0].status])).toEqual([[12, 20, 'IN_RANGE'], [12, 10, 'HIGH'], [12, 10, 'HIGH']]);
    expect(prisma.chemicalConsumptionPeriod.findMany.mock.calls.every(([query]) => !query.where.month)).toBe(true);
  });

  it('still restricts a specific month and its recurring alert history to the selected year', async () => {
    const { service, prisma } = setup([period('2024-01'), period('2026-09'), period('2026-10')]);
    const result = await service.list('2026-09');
    expect(result.periods.map((row) => row.month)).toEqual(['2026-09']);
    expect(prisma.chemicalConsumptionPeriod.findMany.mock.calls[0][0].where.month).toBe('2026-09');
    expect(prisma.chemicalConsumptionPeriod.findMany.mock.calls[1][0].where.month).toEqual({ startsWith: '2026-' });
  });

  it('carries documented leaks forward until removed in a later month', async () => {
    const { service, prisma } = setup([
      { ...period('2026-11'), monthlyFee: 100 },
      { ...period('2026-12'), monthlyFee: 110 },
    ]);
    const historical = { propertyId: property.id, tags: ['leak', '2026-11'], occurredAt: new Date('2026-12-02T00:00Z') };
    prisma.chemicalFollowUpComment.findMany.mockResolvedValue([historical]);

    const december = await service.list('2026-12');
    expect(december.leakFollowUpPropertyIds).toEqual([property.id]);
    expect(december.leakHistoryMonths).toEqual({ [property.id]: ['2026-11'] });
    expect(prisma.chemicalFollowUpComment.findMany).toHaveBeenCalledWith({
      where: { propertyId: { in: [property.id] }, tags: { hasSome: ['leak', 'fuga', 'leak-marker-on', 'leak-marker-off'] } },
      select: { propertyId: true, tags: true, occurredAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    prisma.chemicalFollowUpComment.findMany.mockResolvedValue([
      historical,
      { ...historical, tags: ['leak-marker-off', '2026-12'] },
    ]);
    expect((await service.list('2026-12')).leakFollowUpPropertyIds).toEqual([]);
    expect((await service.list('2026-11')).leakFollowUpPropertyIds).toEqual([property.id]);
  });

  it('includes archived months once and preserves uploaded data and saved fees', async () => {
    const archive = [{ code: property.code, name: property.name, chemicals: [{ name: 'Liquid Chlorine', unit: 'gal', months: [[9, 1, 2, false], [10, 3, 6, false], [11, 5, 10, false]] }], factors: [] }];
    const savedFees = { ...period('2025-10', 0, 10, null), chemicals: [], monthlyFee: 100 };
    const { service } = setup([period('2025-09', 20), savedFees, period('2026-09')], archive);
    const result = await service.list('all');
    expect(result.periods.map((row) => row.month)).toEqual(['2026-09', '2025-11', '2025-10', '2025-09']);
    const september = result.periods.find((row) => row.month === '2025-09')!;
    expect(september.sourceName).toBe('skimmer.pdf');
    expect(september.chemicals[0].quantity).toBe(20);
    const october = result.periods.find((row) => row.month === '2025-10')!;
    expect(october.sourceName).toBe('Skimmer history 2025');
    expect(october.chemicals[0].quantity).toBe(3);
    expect(october.monthlyFee).toBe(100);
    expect(new Set(result.periods.map((row) => `${row.propertyId}|${row.month}`)).size).toBe(result.periods.length);
  });

  it('counts months above 20% of a positive fee across the full history for a monthly alert', async () => {
    const archive = [{ code: property.code, name: property.name, chemicals: [{ name: 'Liquid Chlorine', unit: 'gal', months: [[8, 10, 30, false], [9, 10, 30, false], [10, 10, 30, false]] }], factors: [] }];
    const { service } = setup([
      { ...period('2026-11'), monthlyFee: 100 },
      { ...period('2026-09'), monthlyFee: 120 },
      { ...period('2026-08'), monthlyFee: 0 },
      period('2026-07'),
      { ...period('2026-06', 12, 10, null), monthlyFee: 100 },
      { ...period('2025-10', 0, 10, null), chemicals: [], monthlyFee: 100 },
      { ...period('2025-09'), monthlyFee: 120 },
      { ...period('2024-07'), monthlyFee: 100 },
    ], archive);

    expect((await service.list('2026-11')).overconsumptionMonthCounts).toEqual({ [property.id]: 3 });
    expect((await service.list('all')).overconsumptionMonthCounts).toEqual({ [property.id]: 3 });
    expect((await service.list('2026-09')).overconsumptionMonthCounts).toEqual({});
  });

  it('rejects invalid filters and does not permit importing into all months', async () => {
    const { service, prisma } = setup();
    for (const month of ['', '2026-13', 'global']) await expect(service.list(month)).rejects.toThrow('Choose a valid month.');
    await expect(service.preview({ month: 'all', sourceName: 'skimmer.pdf', rows: [] })).rejects.toThrow('Choose a valid month.');
    expect(prisma.chemicalConsumptionPeriod.findMany).not.toHaveBeenCalled();
  });
});

describe('Skimmer properties without codes', () => {
  const properties = [
    { id: 'lafoy', name: 'NV PROPERTY 10380', code: null, addressLine1: '10380 Lafoy Rd' },
    { id: 'old-nv', name: 'NV PROPERTY 10380', code: 'OLD-CODE', addressLine1: '4623 w Browning ave' },
    { id: 'browning', name: 'NV PROPERTY 4623', code: 'OTHER-CODE', addressLine1: '4623 w Browning ave' },
  ];
  function setup() {
    const prisma = { property: { findMany: jest.fn().mockResolvedValue(properties) }, chemicalConsumptionPeriod: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new ChemicalConsumptionService(prisma as unknown as PrismaService);
    return service;
  }
  it('matches a PDF property by its unique exact address when the code is absent', async () => {
    const [result] = await setup().preview({ month: '2026-10', sourceName: 'skimmer.pdf', rows: [{ propertyName: 'NV PROPERTY HOLDINGS', addressLine1: '10380 Lafoy Rd.' }] });
    expect(result.status).toBe('MATCHED');
    expect(result.matchedProperty?.id).toBe('lafoy');
  });
  it('does not assign a shared address to an arbitrary property', async () => {
    const [result] = await setup().preview({ month: '2026-10', sourceName: 'skimmer.pdf', rows: [{ propertyName: 'NV PROPERTY HOLDINGS', addressLine1: '4623 w Browning ave' }] });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.matchedProperty).toBeNull();
  });
  it('uses the name to disambiguate multiple properties at the same exact address', async () => {
    const [result] = await setup().preview({ month: '2026-10', sourceName: 'skimmer.pdf', rows: [{ propertyName: 'NV PROPERTY 4623', addressLine1: '4623 w Browning ave' }] });
    expect(result.matchedProperty?.id).toBe('browning');
  });
  it('does not fall back to a name when the supplied address does not match', async () => {
    const [result] = await setup().preview({ month: '2026-10', sourceName: 'skimmer.pdf', rows: [{ propertyName: 'NV PROPERTY 4623', addressLine1: '999 Unknown St' }] });
    expect(result.status).toBe('UNMATCHED');
  });
  it('preserves code matching and imports that only supply a property name', async () => {
    const rows = await setup().preview({ month: '2026-10', sourceName: 'skimmer.pdf', rows: [{ propertyName: 'Source label', code: 'OTHER-CODE' }, { propertyName: 'NV PROPERTY 4623' }] });
    expect(rows.map(row => row.matchedProperty?.id)).toEqual(['browning', 'browning']);
  });
});
