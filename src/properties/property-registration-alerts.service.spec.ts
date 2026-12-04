import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { PropertyRegistrationAlertsService } from './property-registration-alerts.service';

describe('PropertyRegistrationAlertsService', () => {
  const recipient = 'ximenam@bluelifepools.com';
  const findMany = jest.fn().mockResolvedValue([]);
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const service = new PropertyRegistrationAlertsService({ propertyRegistrationAlert: { findMany, updateMany } } as never, new ConfigService());

  beforeEach(() => jest.clearAllMocks());

  it('lists only pending alerts for active properties for the designated account', async () => {
    await expect(service.pending(recipient)).resolves.toEqual({ enabled: true, items: [] });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { completedAt: null, property: { deletedAt: null } } }));
    await expect(service.pending('another@example.test')).resolves.toEqual({ enabled: false, items: [] });
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('allows only the designated account to complete a pending alert', async () => {
    await expect(service.complete('another@example.test', 'property-1')).rejects.toThrow(ForbiddenException);
    expect(updateMany).not.toHaveBeenCalled();
    await service.complete(recipient, 'property-1');
    expect(updateMany).toHaveBeenCalledWith({ where: { propertyId: 'property-1', completedAt: null }, data: { completedAt: expect.any(Date) } });
  });
});
