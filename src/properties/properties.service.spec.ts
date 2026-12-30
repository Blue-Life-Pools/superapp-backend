import { PropertiesService } from './properties.service';
import { Prisma } from '@prisma/client';

const editor = { id: 'commercial-user', name: 'Commercial User', email: 'commercial@example.test' };

describe('PropertiesService', () => {
  it('builds the 2026 goal from new commercial accounts and distinct Resurface stages', async () => {
    const properties = jest.fn().mockResolvedValue([
      { chemicalConsumptionPeriods: [{ monthlyFee: new Prisma.Decimal('1200.25') }] },
      { chemicalConsumptionPeriods: [] },
    ]);
    const projects = jest.fn().mockResolvedValue([
      { status: 'Converted', invoiceAmount: new Prisma.Decimal('950.50'), estimateAmount: new Prisma.Decimal('1000') },
      { status: 'Repair Done', invoiceAmount: null, estimateAmount: new Prisma.Decimal('350.25') },
      { status: 'Accepted', invoiceAmount: null, estimateAmount: new Prisma.Decimal('1800') },
    ]);
    const service = new PropertiesService({
      property: { findMany: properties }, opportunity: { findMany: projects },
    } as never, {} as never, {} as never);

    await expect(service.commercialRevenueGoal()).resolves.toEqual({
      year: 2026, goal: 1_000_000, annualizedRecurringRevenue: 14_403,
      convertedResurface: 1_300.75, acceptedResurface: 1_800, total: 17_503.75,
      progressPercent: 1.750375, remaining: 982_496.25, accountsWithoutFee: 1, projectsWithoutAmount: 0,
    });
    expect(properties.mock.lastCall?.[0].where).toMatchObject({ propertyType: 'COMMERCIAL', lifecycleStatus: 'CLIENT' });
    expect(projects.mock.lastCall?.[0].where).toMatchObject({ categories: { has: 'Resurface' }, property: { propertyType: 'COMMERCIAL' } });
  });

  it('updates only the selected monthly fee and audits the change without altering chemical consumption', async () => {
    const tx = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property' }) },
      chemicalConsumptionPeriod: {
        findUnique: jest.fn().mockResolvedValue({ monthlyFee: '1200.00' }),
        upsert: jest.fn(),
      },
      propertyChange: { create: jest.fn() },
    };
    const service = new PropertiesService({ $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as never, {} as never, {} as never);
    const month = '2026-12';
    const input = { month, amount: 1350.25, expectedAmount: 1200 };
    await expect(service.updateMonthlyFee('property', input, editor)).resolves.toEqual({ fee: { month, amount: 1350.25 } });
    expect(tx.chemicalConsumptionPeriod.upsert).toHaveBeenCalledWith({
      where: { propertyId_month: { propertyId: 'property', month } },
      update: { monthlyFee: 1350.25, feeSource: 'MANUAL' },
      create: { propertyId: 'property', month, monthlyFee: 1350.25, feeSource: 'MANUAL' },
    });
    expect(tx.propertyChange.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      propertyId: 'property', userId: editor.id, fields: ['monthlyFee (2026-12)'],
    }) });

    await expect(service.updateMonthlyFee('property', { ...input, expectedAmount: 1100 }, editor)).rejects.toThrow('changed elsewhere');
    expect(tx.chemicalConsumptionPeriod.upsert).toHaveBeenCalledTimes(1);
  });

  it('reads the latest monthly fee from Chemicals and keeps an explicitly recorded zero', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce({ month: '2026-12', monthlyFee: '0.00' }).mockResolvedValueOnce(null);
    const service = new PropertiesService({ chemicalConsumptionPeriod: { findFirst } } as never, {} as never, {} as never);
    await expect(service.latestMonthlyFee('property')).resolves.toEqual({ fee: { month: '2026-12', amount: 0 } });
    expect(findFirst).toHaveBeenCalledWith({
      where: { propertyId: 'property', property: { deletedAt: null }, monthlyFee: { not: null } },
      orderBy: { month: 'desc' },
      select: { month: true, monthlyFee: true },
    });
    await expect(service.latestMonthlyFee('property')).resolves.toEqual({ fee: null });
  });

  it('reports commercial starts and last-service movements with the fee for the selected month', async () => {
    const day = (date: string) => new Date(`${date}T00:00:00Z`);
    const findMany = jest.fn().mockResolvedValue([
      { id: 'both', name: 'Both', serviceStartDate: day('2026-10-01'), lastServiceDate: day('2026-10-31'),
        chemicalConsumptionPeriods: [{ monthlyFee: '300.50' }] },
      { id: 'end', name: 'End', serviceStartDate: day('2026-09-30'), lastServiceDate: day('2026-10-02'),
        chemicalConsumptionPeriods: [] },
      { id: 'start', name: 'Start', serviceStartDate: day('2026-10-15'), lastServiceDate: day('2026-11-01'),
        chemicalConsumptionPeriods: [{ monthlyFee: '0.00' }] },
    ]);
    const service = new PropertiesService({ property: { findMany } } as never, {} as never, {} as never);
    const period = { gte: day('2026-10-01'), lt: day('2026-11-01') };
    await expect(service.serviceMovements('2026-10')).resolves.toEqual({
      month: '2026-10',
      movements: [
        { type: 'START', propertyId: 'both', name: 'Both', date: '2026-10-01', monthlyFee: 300.5 },
        { type: 'END', propertyId: 'both', name: 'Both', date: '2026-10-31', monthlyFee: 300.5 },
        { type: 'END', propertyId: 'end', name: 'End', date: '2026-10-02', monthlyFee: null },
        { type: 'START', propertyId: 'start', name: 'Start', date: '2026-10-15', monthlyFee: 0 },
      ],
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { deletedAt: null, propertyType: 'COMMERCIAL', OR: [{ serviceStartDate: period }, { lastServiceDate: period }] },
      select: expect.objectContaining({ chemicalConsumptionPeriods: { where: { month: '2026-10' }, select: { monthlyFee: true } } }),
    }));
    await expect(service.serviceMovements('2026-13')).rejects.toThrow('Select a valid month');
  });

  it('ties the audit entry to a version-checked property write', async () => {
    const updatedAt = new Date('2026-12-29T15:00:00.000Z');
    const update = jest.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Stale write', {
      code: 'P2025', clientVersion: 'test',
    }));
    const findUnique = jest.fn().mockResolvedValue({ id: 'property-1' });
    const service = new PropertiesService({ property: { update, findUnique } } as never, {} as never, {} as never);

    await expect(service.update('property-1', {
      propertyType: 'RESIDENTIAL', expectedUpdatedAt: updatedAt.toISOString(),
    }, editor)).rejects.toThrow('This property changed elsewhere.');
    expect(update).toHaveBeenCalledWith({
      where: { id: 'property-1', deletedAt: null, updatedAt },
      data: {
        propertyType: 'RESIDENTIAL',
        changes: { create: { userId: editor.id, userName: editor.name, userEmail: editor.email, fields: ['propertyType'] } },
      },
    });
  });

  it('creates a registration alert in the same write as a new property', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'property-1' });
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new PropertiesService({ property: { create, findMany } } as never, {} as never, {} as never);
    jest.spyOn(service, 'provisionSharePointFolder').mockResolvedValue({ id: 'property-1' } as never);

    const input = { name: 'New pool', contacts: [{ email: 'manager@example.test', role: 'PROPERTY_MANAGER' }] };
    await service.create(input, 'Commercial user');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ registrationAlert: { create: { createdBy: 'Commercial user' } } }),
    }));

    findMany.mockResolvedValue([input]);
    await expect(service.create(input, 'Commercial user')).rejects.toThrow(/already exists/);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('blocks the same street address regardless of name, status, and street abbreviation', async () => {
    const client = {
      id: 'client',
      name: 'The Ensley Sarasota Apartments',
      addressLine1: '310 N Cattlemen Rd',
      city: 'Sarasota',
      state: 'FL',
      zipCode: '34232',
      lifecycleStatus: 'CLIENT',
    };
    const lead = {
      ...client,
      id: 'lead',
      name: 'The Ensley',
      addressLine1: '310 N. Cattlemen Road',
      lifecycleStatus: 'LEAD',
    };
    const create = jest.fn();
    const update = jest.fn();
    const service = new PropertiesService({
      property: {
        create,
        update,
        findMany: jest.fn().mockResolvedValue([client]),
        findUnique: jest.fn().mockResolvedValue(lead),
        findFirst: jest.fn().mockResolvedValue(lead),
      },
    } as never, {} as never, {} as never);

    await expect(service.create({ ...lead, contacts: [] }, 'Commercial user'))
      .rejects.toThrow(/address already exists/);
    await expect(service.update(lead.id, { addressLine1: lead.addressLine1 }, editor))
      .rejects.toThrow(/address already exists/);
    await expect(service.restore(lead.id)).rejects.toThrow(/address already exists/);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('persists a water-body-only update including size and gallons', async () => {
    const transaction = {
      property: { update: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      propertyContact: {
        deleteMany: jest.fn(),
        create: jest.fn(),
      },
      contact: { update: jest.fn(), create: jest.fn() },
      waterBody: {
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const prisma = {
      property: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'property-1',
          contacts: [],
        }),
        update: jest.fn(),
      },
      $transaction: jest.fn(
        async (callback: (tx: typeof transaction) => Promise<void>) =>
          callback(transaction),
      ),
    };
    const service = new PropertiesService(
      prisma as never,
      {} as never,
      {} as never,
    );
    jest
      .spyOn(service, 'provisionSharePointFolder')
      .mockResolvedValue({} as never);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: 'property-1' } as never);

    await service.update('property-1', {
      waterBodies: [
        {
          name: 'Pool',
          type: 'SWIMMING_POOL',
          size: 'LARGE',
          gallons: 40000,
          active: true,
        },
        {
          name: 'Fountain',
          type: 'DECORATIVE_WATER_FEATURE',
          active: true,
        },
      ],
    }, editor);

    expect(transaction.property.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        changes: { create: { userId: editor.id, userName: editor.name, userEmail: editor.email, fields: ['waterBodies'] } },
      }),
    }));
    expect(transaction.waterBody.deleteMany).toHaveBeenCalledWith({
      where: { propertyId: 'property-1' },
    });
    expect(transaction.waterBody.createMany).toHaveBeenCalledWith({
      data: [
        {
          propertyId: 'property-1',
          name: 'Pool',
          technicianName: null,
          type: 'SWIMMING_POOL',
          size: 'LARGE',
          gallons: 40000,
          active: true,
        },
        {
          propertyId: 'property-1',
          name: 'Fountain',
          technicianName: null,
          type: 'DECORATIVE_WATER_FEATURE',
          size: null,
          gallons: null,
          active: true,
        },
      ],
    });
    expect(transaction.propertyContact.deleteMany).not.toHaveBeenCalled();
  });
});
