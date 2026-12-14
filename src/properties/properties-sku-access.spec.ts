import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { CreatePropertyDto } from './dto/create-property.dto';
import type { PropertyRegistrationAlertsService } from './property-registration-alerts.service';
import { PropertiesController } from './properties.controller';
import type { PropertiesService } from './properties.service';

const requestFor = (email: string) => ({
  appUser: { email, name: 'CRM user', role: 'SUPER_ADMIN' },
}) as AuthenticatedRequest;

describe('Property SKU access', () => {
  const properties = { update: jest.fn(), create: jest.fn() };
  const controller = new PropertiesController(
    properties as unknown as PropertiesService,
    {} as PropertyRegistrationAlertsService,
  );
  const technology = requestFor('Technology@bluelifepools.com');
  const other = requestFor('other-admin@bluelifepools.com');

  beforeEach(() => jest.clearAllMocks());

  it('allows Technology to edit or clear an existing SKU', () => {
    controller.update('property', { sku: 'NEW-SKU' }, technology);
    controller.update('property', { sku: null }, technology);
    expect(properties.update.mock.calls).toEqual([
      ['property', { sku: 'NEW-SKU' }],
      ['property', { sku: null }],
    ]);
  });

  it('rejects SKU changes by another admin and allows ordinary property edits', () => {
    expect(() => controller.update('property', { sku: 'NEW-SKU' }, other)).toThrow(ForbiddenException);
    expect(() => controller.update('property', { sku: null }, other)).toThrow(ForbiddenException);
    controller.update('property', { name: 'New property name' }, other);
    expect(properties.update.mock.calls).toEqual([
      ['property', { name: 'New property name' }],
    ]);
  });

  it('allows others to register properties without assigning a custom SKU', () => {
    const data = { name: 'New property' } as CreatePropertyDto;
    expect(() => controller.create({ ...data, sku: 'NEW-SKU' }, other)).toThrow(ForbiddenException);
    controller.create({ ...data, sku: null }, other);
    controller.create({ ...data, sku: 'NEW-SKU' }, technology);
    expect(properties.create.mock.calls).toEqual([
      [{ ...data, sku: null }, 'CRM user'],
      [{ ...data, sku: 'NEW-SKU' }, 'CRM user'],
    ]);
  });
});
