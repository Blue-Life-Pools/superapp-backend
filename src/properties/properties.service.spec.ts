import { PropertiesService } from './properties.service';

describe('PropertiesService', () => {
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
    });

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
