import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

export const opportunitySubcategorySelect = {
  id: true,
  name: true,
  category: { select: { id: true, name: true } },
} as const;

export async function opportunitySubcategoryLinks(
  prisma: Pick<PrismaService, 'opportunitySubcategory'>,
  ids: string[],
) {
  const links = ids.map(id => ({ id }));
  if (ids.length && await prisma.opportunitySubcategory.count({ where: { id: { in: ids } } }) !== ids.length) {
    throw new BadRequestException('One or more subcategories are unavailable. Refresh the catalog and try again.');
  }
  return links;
}
