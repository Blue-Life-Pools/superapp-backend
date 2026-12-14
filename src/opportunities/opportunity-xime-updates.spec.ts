import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { PrismaService } from '../prisma/prisma.service';
import { OpportunityXimeUpdatesController } from './opportunity-xime-updates.controller';

const requestFor = (email: string) => ({ appUser: { email, role: 'SUPER_ADMIN' } }) as AuthenticatedRequest;

describe('Private Updates access', () => {
  const data = { count: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() };
  const prisma = { opportunityApproverChange: data } as unknown as PrismaService;
  const query = { status: 'pending' as const, page: 1 };

  beforeEach(() => jest.clearAllMocks());

  it.each(['ximenam@bluelifepools.com', 'another-admin@example.test'])('does not read or change records for %s', async (email) => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    const other = requestFor(email);
    expect(controller.access(other)).toEqual({ enabled: false });
    await expect(controller.list(other, query)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.review(other, 'change-id', { reviewed: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(data.count).not.toHaveBeenCalled();
    expect(data.findMany).not.toHaveBeenCalled();
    expect(data.updateMany).not.toHaveBeenCalled();
  });

  it('lets the Technology account mark a change reviewed and reopen it', async () => {
    const controller = new OpportunityXimeUpdatesController(prisma);
    const owner = requestFor('TECHNOLOGY@bluelifepools.com');
    expect(controller.access(owner)).toEqual({ enabled: true });
    await controller.review(owner, 'change-id', { reviewed: true });
    await controller.review(owner, 'change-id', { reviewed: false });
    expect(data.updateMany.mock.calls).toEqual([
      [{ where: { id: 'change-id', reviewedAt: null }, data: { reviewedAt: expect.any(Date) } }],
      [{ where: { id: 'change-id', reviewedAt: { not: null } }, data: { reviewedAt: null } }],
    ]);
  });
});
