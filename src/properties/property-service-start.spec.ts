import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { PropertiesService } from './properties.service';

describe('Property service start date', () => {
  const editor = { id: 'commercial-user', name: 'Commercial User', email: 'commercial@example.test' };
  const audit = (...fields: string[]) => ({
    create: { userId: editor.id, userName: editor.name, userEmail: editor.email, fields },
  });
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const validate = (serviceStartDate: unknown) => pipe.transform({ serviceStartDate }, { type: 'body', metatype: UpdatePropertyDto });
  it('accepts calendar dates and clearing, and rejects invalid dates and timestamps', async () => {
    expect(await validate('2026-11-16')).toMatchObject({ serviceStartDate: '2026-11-16' });
    expect(await validate('2024-02-29')).toMatchObject({ serviceStartDate: '2024-02-29' });
    expect(await validate(null)).toMatchObject({ serviceStartDate: null });
    for (const invalid of ['', '2026-02-30', '2026-02-29', '11/16/2026', '2026-11-16T05:00:00Z', 123]) await expect(validate(invalid)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('stores midnight UTC, clears with null, and preserves an omitted date', async () => {
    const prisma = { property: { findUnique: jest.fn().mockResolvedValue({ id: 'property', contacts: [], serviceStartDate: new Date('2025-07-20T00:00:00Z') }), update: jest.fn().mockResolvedValue({ id: 'property' }) } };
    const service = new PropertiesService(prisma as never, {} as never, {} as never);
    await service.update('property', { serviceStartDate: '2026-11-16' }, editor);
    expect(prisma.property.update).toHaveBeenLastCalledWith({ where: { id: 'property', deletedAt: null }, data: { serviceStartDate: new Date('2026-11-16T00:00:00.000Z'), changes: audit('serviceStartDate') } });
    await service.update('property', { serviceStartDate: null }, editor);
    expect(prisma.property.update).toHaveBeenLastCalledWith({ where: { id: 'property', deletedAt: null }, data: { serviceStartDate: null, changes: audit('serviceStartDate') } });
    await service.update('property', { leadSource: 'ROUTE' }, editor);
    expect(prisma.property.update).toHaveBeenLastCalledWith({ where: { id: 'property', deletedAt: null }, data: { leadSource: 'ROUTE', changes: audit('leadSource') } });
  });
  it('also saves the date when the property form submits related water bodies', async () => {
    const tx = { property: { update: jest.fn() }, waterBody: { deleteMany: jest.fn(), createMany: jest.fn() } };
    const prisma = { property: { findUnique: jest.fn().mockResolvedValue({ id: 'property', contacts: [] }) }, $transaction: jest.fn(async callback => callback(tx)) };
    const service = new PropertiesService(prisma as never, {} as never, {} as never);
    jest.spyOn(service, 'provisionSharePointFolder').mockResolvedValue({} as never);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'property' } as never);
    await service.update('property', { serviceStartDate: '2026-01-01', waterBodies: [] }, editor);
    expect(tx.property.update).toHaveBeenCalledWith({ where: { id: 'property', deletedAt: null }, data: { serviceStartDate: new Date('2026-01-01T00:00:00.000Z'), changes: audit('serviceStartDate', 'waterBodies') } });
  });
});

describe('Property service termination dates', () => {
  const editor = { id: 'commercial-user', name: 'Commercial User', email: 'commercial@example.test' };
  const timestamp = new Date('2026-12-29T15:00:00.000Z');
  const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

  function setup(lastServiceDate: Date | null = null) {
    const update = jest.fn().mockResolvedValue({ id: 'property' });
    const findUnique = jest.fn().mockResolvedValue({ id: 'property', lastServiceDate, updatedAt: timestamp });
    const service = new PropertiesService({ property: { findUnique, update } } as never, {} as never, {} as never);
    return { service, update };
  }

  it('proposes an audited date 30 calendar days after notice across a year boundary', async () => {
    const { service, update } = setup();
    await service.update('property', { terminationNoticeDate: '2026-12-20' }, editor);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'property', deletedAt: null, updatedAt: timestamp },
      data: {
        terminationNoticeDate: date('2026-12-20'),
        lastServiceDate: date('2027-01-19'),
        changes: { create: {
          userId: editor.id, userName: editor.name, userEmail: editor.email,
          fields: ['terminationNoticeDate', 'lastServiceDate'],
        } },
      },
    });
  });

  it('accepts a manual last service date and preserves it when correcting the notice', async () => {
    const { service, update } = setup(date('2027-01-25'));
    await service.update('property', { terminationNoticeDate: '2026-12-22' }, editor);
    expect(update.mock.lastCall?.[0].data).not.toHaveProperty('lastServiceDate');
    await service.update('property', { lastServiceDate: '2027-01-27' }, editor);
    expect(update.mock.lastCall?.[0].data.lastServiceDate).toEqual(date('2027-01-27'));
    await service.update('property', { lastServiceDate: null }, editor);
    expect(update.mock.lastCall?.[0].data.lastServiceDate).toBeNull();
  });

  it('rejects invalid calendar dates and full timestamps for both fields', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    for (const field of ['terminationNoticeDate', 'lastServiceDate']) {
      for (const value of ['2026-02-30', '2026-12-20T00:00:00Z']) {
        await expect(pipe.transform({ [field]: value }, { type: 'body', metatype: UpdatePropertyDto }))
          .rejects.toBeInstanceOf(BadRequestException);
      }
    }
  });
});
