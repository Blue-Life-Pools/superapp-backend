import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class PropertyRegistrationAlertsService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private isRecipient(email: string) {
    const recipient = this.config.get<string>('PROPERTY_REGISTRATION_ALERT_RECIPIENT')?.trim().toLowerCase()
      || 'ximenam@bluelifepools.com';
    return email.trim().toLowerCase() === recipient;
  }

  async pending(email: string) {
    if (!this.isRecipient(email)) return { enabled: false, items: [] };

    const items = await this.prisma.propertyRegistrationAlert.findMany({
      where: { completedAt: null, property: { deletedAt: null } },
      orderBy: [{ createdAt: 'desc' }, { propertyId: 'desc' }],
      select: {
        createdBy: true,
        createdAt: true,
        property: {
          select: { id: true, name: true, sku: true, addressLine1: true, city: true, state: true, zipCode: true },
        },
      },
    });
    return { enabled: true, items };
  }

  async complete(email: string, propertyId: string) {
    if (!this.isRecipient(email)) throw new ForbiddenException('This account cannot manage property registration alerts.');

    await this.prisma.propertyRegistrationAlert.updateMany({
      where: { propertyId, completedAt: null },
      data: { completedAt: new Date() },
    });
  }
}
