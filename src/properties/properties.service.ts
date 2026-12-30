import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  BadGatewayException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import type { UpdatePropertyMonthlyFeeDto } from './dto/property-monthly-fee.dto';
import { SharePointService } from '../sharepoint/sharepoint.service';
import { CreateSalesActivityDto } from './dto/create-sales-activity.dto';
import { CreateProposalFollowUpDto } from './dto/create-proposal-follow-up.dto';
import { UpdateSalesActivityDto } from './dto/update-sales-activity.dto';
import { CreateProposalEmailDraftDto } from './dto/create-proposal-email-draft.dto';
import { EmailDraftsService } from '../email-drafts/email-drafts.service';
import { proposalHistoryWindow, summarizeProposalHistory } from './proposal-context';
import { estimateProposalChemicals } from './proposal-chemical-estimate';
import { ProposalChemicalEstimateDto } from './dto/proposal-chemical-estimate.dto';
import { withInternalProposalName } from './proposal-internal-name';

type UploadedImageFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
};

type UploadedProposalFile = {
  buffer: Buffer;
  originalname: string;
};

type PropertyAddress = {
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
};

const streetAliases: Record<string, string> = {
  avenue: 'ave', boulevard: 'blvd', circle: 'cir', court: 'ct',
  drive: 'dr', lane: 'ln', place: 'pl', road: 'rd', street: 'st',
  north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
};

@Injectable()
export class PropertiesService {
  private readonly logger = new Logger(PropertiesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sharePoint: SharePointService,
    private readonly emailDrafts: EmailDraftsService,
  ) {}

  private normalizePropertyIdentity(value: string | null | undefined) {
    return (value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  private samePropertyAddress(first: PropertyAddress, second: PropertyAddress) {
    const streetKey = (value: string | null | undefined) =>
      this.normalizePropertyIdentity(value)
        .split(' ')
        .map((token) => Object.hasOwn(streetAliases, token) ? streetAliases[token] : token)
        .join(' ');
    const street = streetKey(first.addressLine1);
    const city = this.normalizePropertyIdentity(first.city);
    const state = this.normalizePropertyIdentity(first.state);
    const firstZip = this.normalizePropertyIdentity(first.zipCode).split(' ')[0];
    const secondZip = this.normalizePropertyIdentity(second.zipCode).split(' ')[0];
    const sameZip = Boolean(firstZip && firstZip === secondZip);

    return Boolean(
      street && street === streetKey(second.addressLine1) &&
      city === this.normalizePropertyIdentity(second.city) &&
      state === this.normalizePropertyIdentity(second.state) &&
      (sameZip || (city && state && (!firstZip || !secondZip))),
    );
  }

  private sharePointProvisioningError(error: unknown) {
    const detail = error instanceof Error ? error.message : '';

    if (detail.includes('Microsoft authentication failed')) {
      return 'Microsoft rejected the SharePoint credentials. Update the Microsoft client secret in Vercel.';
    }
    if (detail.includes('Missing Microsoft integration configuration')) {
      return 'The Microsoft connection is incomplete in Vercel.';
    }
    if (
      detail.includes('Missing SharePoint configuration') ||
      detail.includes('Invalid SharePoint site configuration')
    ) {
      return 'The SharePoint site configuration is incomplete or invalid in Vercel.';
    }
    if (detail.includes('SharePoint library not found')) {
      return 'The configured SharePoint document library could not be found.';
    }
    if (detail.includes('Microsoft Graph request failed (401)')) {
      return 'Microsoft rejected the SharePoint connection. Check the credentials in Vercel.';
    }
    if (detail.includes('Microsoft Graph request failed (403)')) {
      return 'The Microsoft application does not have permission to create folders in SharePoint.';
    }
    if (detail.includes('Microsoft Graph request failed (404)')) {
      return 'The configured SharePoint site, library, or parent folder could not be found.';
    }

    return 'Check the SharePoint connection and try again.';
  }

  findAll() {
    return this.prisma.property.findMany({
      where: {
        deletedAt: null,
      },
      orderBy: {
        name: 'asc',
      },

      include: {
        managementCompany: true,

        contacts: {
          include: {
            contact: true,
          },
        },

        waterBodies: true,

        salesActivities: {
          orderBy: {
            occurredAt: 'desc',
          },
          include: {
            followUps: {
              orderBy: {
                occurredAt: 'desc',
              },
            },
          },
        },

        quickbooksEstimates: {
          orderBy: { estimateNumber: 'desc' },
          include: { lines: { orderBy: { lineNumber: 'asc' } } },
        },
      },
    });
  }

  async latestMonthlyFee(propertyId: string, month?: string) {
    const period = await this.prisma.chemicalConsumptionPeriod.findFirst({
      where: { propertyId, property: { deletedAt: null }, monthlyFee: { not: null }, ...(month ? { month } : {}) },
      orderBy: { month: 'desc' },
      select: { month: true, monthlyFee: true },
    });
    return { fee: period?.monthlyFee == null ? null : { month: period.month, amount: Number(period.monthlyFee) } };
  }

  async updateMonthlyFee(propertyId: string, { month, amount, expectedAmount }: UpdatePropertyMonthlyFeeDto,
    user: { id: string; name: string; email: string }) {
    const conflict = () => new ConflictException('This monthly fee changed elsewhere. Reload the month and try again.');
    try {
      return await this.prisma.$transaction(async tx => {
        const property = await tx.property.findFirst({ where: { id: propertyId, deletedAt: null }, select: { id: true } });
        if (!property) throw new NotFoundException('Property not found.');

        const where = { propertyId_month: { propertyId, month } };
        const existing = await tx.chemicalConsumptionPeriod.findUnique({ where, select: { monthlyFee: true } });
        const currentAmount = existing?.monthlyFee == null ? null : Number(existing.monthlyFee);
        if (currentAmount !== expectedAmount) throw conflict();

        if (currentAmount !== amount) {
          const update = { monthlyFee: amount, feeSource: 'MANUAL' };
          await tx.chemicalConsumptionPeriod.upsert({ where, update, create: { propertyId, month, ...update } });
          await tx.propertyChange.create({ data: {
            propertyId, userId: user.id, userName: user.name, userEmail: user.email, fields: [`monthlyFee (${month})`],
          } });
        }
        return { fee: { month, amount } };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) throw conflict();
      throw error;
    }
  }

  async serviceMovements(month?: string) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith('0000')) {
      throw new BadRequestException('Select a valid month in YYYY-MM format.');
    }
    const from = new Date(`${month}-01T00:00:00.000Z`);
    const before = new Date(from);
    before.setUTCMonth(before.getUTCMonth() + 1);
    const period = { gte: from, lt: before };
    const properties = await this.prisma.property.findMany({
      where: {
        deletedAt: null,
        propertyType: 'COMMERCIAL',
        OR: [{ serviceStartDate: period }, { lastServiceDate: period }],
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true, name: true, serviceStartDate: true, lastServiceDate: true,
        chemicalConsumptionPeriods: { where: { month }, select: { monthlyFee: true } },
      },
    });
    const movements = properties.flatMap(property => {
      const fee = property.chemicalConsumptionPeriods[0]?.monthlyFee;
      const account = { propertyId: property.id, name: property.name, monthlyFee: fee == null ? null : Number(fee) };
      const dates = [['START', property.serviceStartDate], ['END', property.lastServiceDate]] as const;
      return dates.flatMap(([type, date]) => date && date >= from && date < before
        ? [{ ...account, type, date: date.toISOString().slice(0, 10) }]
        : []);
    });
    return { month, movements };
  }

  async commercialRevenueGoal() {
    const year = 2026;
    const goal = 1_000_000;
    const period = { gte: new Date(`${year}-01-01T00:00:00Z`), lt: new Date(`${year + 1}-01-01T00:00:00Z`) };
    const commercialProperty = { deletedAt: null, propertyType: 'COMMERCIAL' };
    const [properties, projects] = await Promise.all([
      this.prisma.property.findMany({
        where: { ...commercialProperty, lifecycleStatus: 'CLIENT', serviceStartDate: period },
        select: { chemicalConsumptionPeriods: {
          where: { month: { gte: `${year}-01`, lte: `${year}-12` }, monthlyFee: { not: null } },
          orderBy: { month: 'desc' }, take: 1, select: { monthlyFee: true },
        } },
      }),
      this.prisma.opportunity.findMany({
        where: {
          deletedAt: null, categories: { has: 'Resurface' }, property: commercialProperty,
          OR: [
            { status: { in: ['Converted', 'Repair Done'], mode: 'insensitive' },
              OR: [{ invoiceDate: period }, { invoiceDate: null, actualRepairDate: period }] },
            { status: { equals: 'Accepted', mode: 'insensitive' }, approvalDate: period, invoiceDate: null, actualRepairDate: null },
          ],
        },
        select: { status: true, estimateAmount: true, invoiceAmount: true },
      }),
    ]);
    const monthlyFees = properties.flatMap(property => {
      const fee = property.chemicalConsumptionPeriods[0]?.monthlyFee;
      return fee == null ? [] : [fee];
    });
    const sum = (values: Prisma.Decimal[]) => values.reduce((total, value) => total.plus(value), new Prisma.Decimal(0));
    const annualized = sum(monthlyFees).times(12);
    const converted: Prisma.Decimal[] = [];
    const accepted: Prisma.Decimal[] = [];
    let projectsWithoutAmount = 0;
    for (const project of projects) {
      const isAccepted = project.status?.toLowerCase() === 'accepted';
      const value = isAccepted ? project.estimateAmount : project.invoiceAmount ?? project.estimateAmount;
      if (value == null) projectsWithoutAmount++;
      else (isAccepted ? accepted : converted).push(value);
    }
    const convertedTotal = sum(converted);
    const acceptedTotal = sum(accepted);
    const total = annualized.plus(convertedTotal).plus(acceptedTotal);
    return {
      year, goal, annualizedRecurringRevenue: annualized.toNumber(), convertedResurface: convertedTotal.toNumber(),
      acceptedResurface: acceptedTotal.toNumber(), total: total.toNumber(), progressPercent: total.div(goal).times(100).toNumber(),
      remaining: Prisma.Decimal.max(0, new Prisma.Decimal(goal).minus(total)).toNumber(),
      accountsWithoutFee: properties.length - monthlyFees.length, projectsWithoutAmount,
    };
  }

  async proposalContext(id: string) {
    const property = await this.prisma.property.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!property) throw new NotFoundException('Property not found');
    const window = proposalHistoryWindow();
    const periods = await this.prisma.chemicalConsumptionPeriod.findMany({
      where: { propertyId: id, month: { gte: window.from, lt: window.before } },
      select: { month: true, monthlyFee: true, sourceName: true, chemicals: true },
      orderBy: { month: 'asc' },
    });
    return { ...summarizeProposalHistory(periods), window };
  }

  async proposalChemicalEstimate(id: string, data: ProposalChemicalEstimateDto) {
    const property = await this.prisma.property.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!property) throw new NotFoundException('Property not found');
    const window = proposalHistoryWindow();
    const periods = { month: { gte: window.from, lt: window.before }, sourceName: { not: null } };
    const candidates = await this.prisma.property.findMany({
      where: { id: { not: id }, deletedAt: null, chemicalConsumptionPeriods: { some: periods } },
      select: {
        waterBodies: { where: { active: true }, select: { type: true, size: true, gallons: true } },
        chemicalConsumptionPeriods: { where: periods, select: { sourceName: true, chemicals: true } },
      },
    });
    return { estimate: estimateProposalChemicals(data.waterBodies, candidates), window };
  }

  async findOne(id: string) {
    const property = await this.prisma.property.findUnique({
      where: {
        id,
      },

      include: {
        managementCompany: true,

        contacts: {
          include: {
            contact: true,
          },
        },

        waterBodies: true,

        salesActivities: {
          orderBy: {
            occurredAt: 'desc',
          },
          include: {
            followUps: {
              orderBy: {
                occurredAt: 'desc',
              },
            },
          },
        },

        quickbooksEstimates: {
          orderBy: { estimateNumber: 'desc' },
          include: { lines: { orderBy: { lineNumber: 'asc' } } },
        },
      },
    });

    if (!property) {
      throw new NotFoundException(`No se encontró la propiedad con id ${id}`);
    }

    return property;
  }

  async create(data: CreatePropertyDto, createdBy: string) {
    const { contacts, waterBodies, managementCompanyName, ...propertyData } =
      data;
    propertyData.name = propertyData.name.trim();
    const normalizedManagementCompanyName = managementCompanyName?.trim();
    const normalizedEmails = contacts.map((contact) =>
      contact.email.trim().toLowerCase(),
    );

    const existingProperties = await this.prisma.property.findMany({
      select: {
        name: true,
        addressLine1: true,
        city: true,
        state: true,
        zipCode: true,
        deletedAt: true,
      },
    });
    const requestedName = this.normalizePropertyIdentity(propertyData.name);
    const duplicate = existingProperties.find((property) =>
      this.normalizePropertyIdentity(property.name) === requestedName ||
      this.samePropertyAddress(propertyData, property),
    );

    if (duplicate) {
      throw new BadRequestException(
        this.samePropertyAddress(propertyData, duplicate)
          ? `A property with this address already exists: "${duplicate.name}". Open the existing record instead of creating a duplicate.`
          : duplicate.deletedAt
            ? `A deleted property named "${duplicate.name}" already exists. Restore that record instead of creating a duplicate.`
            : `A property named "${duplicate.name}" already exists. Open the existing record instead of creating a duplicate.`,
      );
    }

    if (!contacts.some((contact) => contact.role === 'PROPERTY_MANAGER')) {
      throw new BadRequestException(
        'At least one Property Manager contact is required.',
      );
    }

    if (new Set(normalizedEmails).size !== normalizedEmails.length) {
      throw new BadRequestException(
        'Contact email addresses cannot be duplicated.',
      );
    }

    if (contacts.filter((contact) => contact.isPrimary).length > 1) {
      throw new BadRequestException('Only one contact can be primary.');
    }

    const requestedPrimaryIndex = contacts.findIndex(
      (contact) => contact.isPrimary,
    );
    const primaryIndex =
      requestedPrimaryIndex >= 0
        ? requestedPrimaryIndex
        : contacts.findIndex((contact) => contact.role === 'PROPERTY_MANAGER');

    const property = await this.prisma.property.create({
      data: {
        ...propertyData,
        registrationAlert: { create: { createdBy } },
        ...(normalizedManagementCompanyName
          ? {
              managementCompany: {
                connectOrCreate: {
                  where: { name: normalizedManagementCompanyName },
                  create: { name: normalizedManagementCompanyName },
                },
              },
            }
          : {}),
        contacts: {
          create: contacts.map((contact, index) => ({
            role: contact.role,
            isPrimary: index === primaryIndex,
            contact: {
              create: {
                firstName: contact.firstName?.trim() || null,
                lastName: contact.lastName?.trim() || null,
                email: contact.email.trim().toLowerCase(),
                phone: contact.phone?.trim() || null,
              },
            },
          })),
        },
        ...(waterBodies
          ? {
              waterBodies: {
                create: waterBodies.map((waterBody) => ({
                  name: waterBody.name.trim(),
                  technicianName: waterBody.technicianName?.trim() || null,
                  type: waterBody.type,
                  size: waterBody.size ?? null,
                  gallons: waterBody.gallons ?? null,
                  active: waterBody.active ?? true,
                })),
              },
            }
          : {}),
      },
      include: {
        managementCompany: true,
        contacts: {
          include: {
            contact: true,
          },
        },
        waterBodies: true,
        salesActivities: {
          include: {
            followUps: {
              orderBy: {
                occurredAt: 'desc',
              },
            },
          },
        },
      },
    });

    try {
      return await this.provisionSharePointFolder(property.id);
    } catch (error) {
      this.logger.error(
        `SharePoint folder creation failed for property ${property.id}`,
        error instanceof Error ? error.stack : undefined,
      );
      return property;
    }
  }

  async provisionSharePointFolder(id: string) {
    const property = await this.prisma.property.findFirst({
      where: { id, deletedAt: null },
      include: { waterBodies: true },
    });

    if (!property) {
      throw new NotFoundException(`No se encontró la propiedad con id ${id}`);
    }

    try {
      let propertyFolderId = property.sharepointFolderId;
      let propertyFolderUrl = property.sharepointFolderUrl;

      if (!propertyFolderId) {
        if (propertyFolderUrl) {
          const resolvedFolder =
            await this.sharePoint.resolveFolderFromWebUrl(propertyFolderUrl);
          propertyFolderId = resolvedFolder.id;
          propertyFolderUrl = resolvedFolder.webUrl;
        }

        if (!propertyFolderId) {
          const createdFolder = await this.sharePoint.createPropertyFolder(
            property.id,
            property.name,
            property.propertyType,
          );
          propertyFolderId = createdFolder.id;
          propertyFolderUrl = createdFolder.webUrl;
        }

        await this.prisma.property.update({
          where: { id },
          data: {
            sharepointFolderId: propertyFolderId,
            sharepointFolderUrl: propertyFolderUrl,
          },
        });
      }

      if (!propertyFolderId) {
        throw new Error('The property SharePoint folder is not available.');
      }

      await this.sharePoint.ensureWaterBodyFolders(
        propertyFolderId,
        property.waterBodies.map((waterBody) => waterBody.name),
      );
      return this.findOne(id);
    } catch (error) {
      this.logger.error(
        `SharePoint provisioning failed for property ${id}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new BadGatewayException(
        `The SharePoint folder could not be created. ${this.sharePointProvisioningError(error)}`,
      );
    }
  }

  async matchExistingSharePointFolders() {
    const properties = await this.prisma.property.findMany({
      where: {
        deletedAt: null,
        OR: [{ sharepointFolderId: null }, { sharepointFolderUrl: null }],
      },
      select: {
        id: true,
        name: true,
        propertyType: true,
      },
      orderBy: { name: 'asc' },
    });
    const result =
      await this.sharePoint.matchExistingPropertyFolders(properties);
    const propertyById = new Map(
      properties.map((property) => [property.id, property]),
    );

    if (result.matches.length > 0) {
      await this.prisma.$transaction(
        result.matches.map(({ propertyId, folder }) =>
          this.prisma.property.update({
            where: { id: propertyId },
            data: {
              sharepointFolderId: folder.id,
              sharepointFolderUrl: folder.webUrl,
            },
          }),
        ),
      );
    }

    const matchedIds = new Set(
      result.matches.map(({ propertyId }) => propertyId),
    );
    const ambiguousIds = new Set(
      result.ambiguous.map(({ propertyId }) => propertyId),
    );

    return {
      scanned: properties.length,
      matched: result.matches.map(({ propertyId, folder }) => ({
        propertyId,
        propertyName: propertyById.get(propertyId)?.name ?? propertyId,
        propertyType: propertyById.get(propertyId)?.propertyType ?? null,
        folderName: folder.name,
        folderUrl: folder.webUrl,
      })),
      ambiguous: result.ambiguous,
      unmatched: properties
        .filter(
          (property) =>
            !matchedIds.has(property.id) && !ambiguousIds.has(property.id),
        )
        .map((property) => ({
          propertyId: property.id,
          propertyName: property.name,
          propertyType: property.propertyType,
        })),
      folderCounts: result.folderCounts,
    };
  }

  async uploadWaterBodyPhoto(
    propertyId: string,
    waterBodyId: string,
    file: UploadedImageFile,
  ) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      include: { waterBodies: true },
    });
    const waterBody = property?.waterBodies.find(
      (item) => item.id === waterBodyId,
    );

    if (!property || !waterBody) {
      throw new NotFoundException(
        'The water body does not belong to this property.',
      );
    }

    try {
      let propertyFolderId = property.sharepointFolderId;

      if (!propertyFolderId || !property.sharepointFolderUrl) {
        await this.provisionSharePointFolder(propertyId);
        const refreshedProperty = await this.prisma.property.findUnique({
          where: { id: propertyId },
        });
        propertyFolderId = refreshedProperty?.sharepointFolderId ?? null;
      }

      if (!propertyFolderId) {
        throw new Error('The property SharePoint folder is not available.');
      }

      const [waterBodyFolder] = await this.sharePoint.ensureWaterBodyFolders(
        propertyFolderId,
        [waterBody.name],
      );

      if (!waterBodyFolder) {
        throw new Error('The water body SharePoint folder is not available.');
      }

      return await this.sharePoint.uploadWaterBodyPhoto(
        waterBodyFolder.id,
        file.originalname,
        file.buffer,
        file.mimetype,
      );
    } catch (error) {
      this.logger.error(
        `Water body photo upload failed for property ${propertyId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new BadGatewayException(
        'The water body photo could not be uploaded.',
      );
    }
  }

  async storeProposalPdf(
    propertyId: string,
    activityId: string,
    file: UploadedProposalFile,
  ) {
    const [property, activity] = await Promise.all([
      this.prisma.property.findFirst({
        where: { id: propertyId, deletedAt: null },
      }),
      this.prisma.salesActivity.findFirst({
        where: {
          id: activityId,
          propertyId,
          type: 'PROPOSAL',
        },
      }),
    ]);

    if (!property || !activity) {
      throw new NotFoundException('Proposal not found for this property.');
    }

    try {
      let propertyFolderId = property.sharepointFolderId;
      if (!propertyFolderId) {
        await this.provisionSharePointFolder(propertyId);
        const refreshedProperty = await this.prisma.property.findUnique({
          where: { id: propertyId },
          select: { sharepointFolderId: true },
        });
        propertyFolderId = refreshedProperty?.sharepointFolderId ?? null;
      }

      if (!propertyFolderId) {
        throw new Error('The property SharePoint folder is not available.');
      }

      const uploaded = await this.sharePoint.uploadProposalPdf(
        propertyFolderId,
        activityId,
        file.originalname,
        file.buffer,
      );

      return this.prisma.salesActivity.update({
        where: { id: activityId },
        data: {
          proposalPdfSharepointId: uploaded.id,
          proposalPdfSharepointUrl: uploaded.webUrl,
          proposalPdfFileName: uploaded.name,
          proposalPdfUploadedAt: new Date(),
        },
        include: {
          followUps: {
            orderBy: {
              occurredAt: 'desc',
            },
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `Proposal PDF SharePoint upload failed for proposal ${activityId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new BadGatewayException(
        'The proposal PDF could not be saved to SharePoint.',
      );
    }
  }

  async createSalesActivity(propertyId: string, data: CreateSalesActivityDto) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
    });

    if (!property) {
      throw new NotFoundException(
        `No se encontró la propiedad con id ${propertyId}`,
      );
    }

    return this.prisma.salesActivity.create({
      data: {
        propertyId,
        type: data.type,
        notes: data.notes,
        proposalData: data.proposalData && 'internalName' in data.proposalData
          ? withInternalProposalName(data.proposalData, data.proposalData.internalName)
          : data.proposalData as Prisma.InputJsonObject | undefined,
        occurredAt: new Date(),
      },
    });
  }

  async createProposalEmailDraft(
    propertyId: string,
    activityId: string,
    data: CreateProposalEmailDraftDto,
    file: UploadedProposalFile,
  ) {
    const activity = await this.prisma.salesActivity.findFirst({
      where: {
        id: activityId,
        propertyId,
        type: 'PROPOSAL',
      },
    });

    if (!activity) {
      throw new NotFoundException('Proposal not found for this property.');
    }

    await this.storeProposalPdf(propertyId, activityId, file);

    try {
      const draft = await this.emailDrafts.createProposalDraft({
        ...data,
        fileName: file.originalname,
        content: file.buffer,
      });

      return this.prisma.salesActivity.update({
        where: { id: activityId },
        data: {
          emailDraftId: draft.id,
          emailDraftWebUrl: draft.webLink,
          emailDraftCreatedAt: new Date(),
          emailDraftFileName: file.originalname,
        },
        include: {
          followUps: {
            orderBy: {
              occurredAt: 'desc',
            },
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `Outlook draft creation failed for proposal ${activityId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new BadGatewayException(
        'The proposal was saved, but the Outlook draft could not be created.',
      );
    }
  }

  async updateSalesActivityStatus(
    propertyId: string,
    activityId: string,
    status: 'CREATED' | 'SENT' | 'APPROVED' | 'REJECTED' | 'EXPIRED',
  ) {
    const activity = await this.prisma.salesActivity.findFirst({
      where: { id: activityId, propertyId },
    });

    if (!activity) {
      throw new NotFoundException('Proposal not found for this property.');
    }

    const now = new Date();
    return this.prisma.salesActivity.update({
      where: { id: activityId },
      data: {
        status,
        ...(status === 'CREATED'
          ? { sentAt: null, approvedAt: null, rejectedAt: null }
          : {}),
        ...(status === 'SENT'
          ? { sentAt: now, approvedAt: null, rejectedAt: null }
          : {}),
        ...(status === 'APPROVED'
          ? {
              approvedAt: activity.approvedAt ?? now,
              rejectedAt: null,
              sentAt: activity.sentAt ?? now,
            }
          : {}),
        ...(status === 'REJECTED'
          ? {
              rejectedAt: activity.rejectedAt ?? now,
              approvedAt: null,
              sentAt: activity.sentAt ?? now,
            }
          : {}),
        ...(status === 'EXPIRED'
          ? {
              approvedAt: null,
              rejectedAt: null,
              sentAt: activity.sentAt ?? now,
            }
          : {}),
      },
      include: {
        followUps: {
          orderBy: {
            occurredAt: 'desc',
          },
        },
      },
    });
  }

  async createProposalFollowUp(
    propertyId: string,
    activityId: string,
    data: CreateProposalFollowUpDto,
  ) {
    const activity = await this.prisma.salesActivity.findFirst({
      where: { id: activityId, propertyId },
    });

    if (!activity) {
      throw new NotFoundException('Proposal not found for this property.');
    }

    const now = new Date();
    return this.prisma.$transaction(async (transaction) => {
      await transaction.proposalFollowUp.create({
        data: {
          salesActivityId: activityId,
          occurredAt: now,
          notes: data.notes?.trim() || null,
          channel: data.channel ?? 'EMAIL',
        },
      });

      return transaction.salesActivity.update({
        where: { id: activityId },
        data: {
          status: 'SENT',
          sentAt: now,
          approvedAt: null,
          rejectedAt: null,
        },
        include: {
          followUps: {
            orderBy: {
              occurredAt: 'desc',
            },
          },
        },
      });
    });
  }

  async updateSalesActivity(
    propertyId: string,
    activityId: string,
    data: UpdateSalesActivityDto,
  ) {
    const activity = await this.prisma.salesActivity.findFirst({
      where: { id: activityId, propertyId },
    });
    if (!activity) {
      throw new NotFoundException(
        'Sales activity not found for this property.',
      );
    }
    return this.prisma.salesActivity.update({
      where: { id: activityId },
      data: {
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
        ...(data.internalName !== undefined ? { proposalData: withInternalProposalName(activity.proposalData, data.internalName) } : {}),
      },
      include: {
        followUps: {
          orderBy: {
            occurredAt: 'desc',
          },
        },
      },
    });
  }

  async deleteSalesActivity(propertyId: string, activityId: string) {
    const activity = await this.prisma.salesActivity.findFirst({
      where: { id: activityId, propertyId },
    });
    if (!activity) {
      throw new NotFoundException(
        'Sales activity not found for this property.',
      );
    }
    return this.prisma.salesActivity.delete({ where: { id: activityId } });
  }

  findDeleted() {
    return this.prisma.property.findMany({
      where: {
        deletedAt: { not: null },
      },
      orderBy: {
        deletedAt: 'desc',
      },
      include: {
        managementCompany: true,
        contacts: {
          include: { contact: true },
        },
        waterBodies: true,
        salesActivities: {
          include: {
            followUps: {
              orderBy: {
                occurredAt: 'desc',
              },
            },
          },
        },
      },
    });
  }

  async update(id: string, data: UpdatePropertyDto, user: { id: string; name: string; email: string }) {
    const { contacts, waterBodies, managementCompanyName, serviceStartDate, terminationNoticeDate, lastServiceDate, expectedUpdatedAt, ...propertyData } =
      data;
    const serviceStartUpdate = serviceStartDate === undefined ? {} : {
      serviceStartDate: serviceStartDate === null ? null : new Date(`${serviceStartDate}T00:00:00.000Z`),
    };
    const normalizedManagementCompanyName = managementCompanyName?.trim();
    const existing = await this.prisma.property.findUnique({
      where: {
        id,
        deletedAt: null,
      },
      include: {
        contacts: true,
      },
    });

    if (!existing) {
      throw new NotFoundException(`No se encontró la propiedad con id ${id}`);
    }

    const sharePointLinkUpdate = propertyData.sharepointFolderUrl !== undefined
      && propertyData.sharepointFolderUrl !== existing.sharepointFolderUrl
      ? { sharepointFolderId: null } : {};
    const identityFields = ['name', 'addressLine1', 'city', 'state', 'zipCode'] as const;
    if (identityFields.some((field) => propertyData[field] !== undefined)) {
      const candidateName = propertyData.name ?? existing.name;
      const candidateAddress = {
        addressLine1: propertyData.addressLine1 ?? existing.addressLine1,
        city: propertyData.city ?? existing.city,
        state: propertyData.state ?? existing.state,
        zipCode: propertyData.zipCode ?? existing.zipCode,
      };
      const peers = await this.prisma.property.findMany({
        where: { id: { not: id }, deletedAt: null },
        select: { name: true, addressLine1: true, city: true, state: true, zipCode: true },
      });
      const duplicatePeer = peers.find((property) =>
        this.normalizePropertyIdentity(property.name) === this.normalizePropertyIdentity(candidateName) ||
        this.samePropertyAddress(candidateAddress, property),
      );
      if (duplicatePeer) {
        throw new BadRequestException(
          `A property with this name or address already exists: "${duplicatePeer.name}". Open the existing record instead of creating a duplicate.`,
        );
      }
    }

    const serviceEndUpdate: { terminationNoticeDate?: Date | null; lastServiceDate?: Date | null } = {};
    if (terminationNoticeDate !== undefined) {
      serviceEndUpdate.terminationNoticeDate = terminationNoticeDate === null ? null : new Date(`${terminationNoticeDate}T00:00:00.000Z`);
    }
    if (lastServiceDate !== undefined) {
      serviceEndUpdate.lastServiceDate = lastServiceDate === null ? null : new Date(`${lastServiceDate}T00:00:00.000Z`);
    } else if (serviceEndUpdate.terminationNoticeDate && existing.lastServiceDate == null) {
      const suggestedDate = new Date(serviceEndUpdate.terminationNoticeDate);
      suggestedDate.setUTCDate(suggestedDate.getUTCDate() + 30);
      serviceEndUpdate.lastServiceDate = suggestedDate;
    }
    const fields = Object.entries({ ...data, ...serviceEndUpdate })
      .filter(([field, value]) => value !== undefined && field !== 'formattedAddress' && field !== 'expectedUpdatedAt')
      .map(([field]) => field);
    const update: Prisma.PropertyUpdateInput = {
      ...propertyData,
      ...serviceStartUpdate,
      ...serviceEndUpdate,
      ...sharePointLinkUpdate,
      ...(managementCompanyName !== undefined ? {
        managementCompany: normalizedManagementCompanyName ? {
          connectOrCreate: {
            where: { name: normalizedManagementCompanyName },
            create: { name: normalizedManagementCompanyName },
          },
        } : { disconnect: true },
      } : {}),
      ...(fields.length ? {
        changes: { create: { userId: user.id, userName: user.name, userEmail: user.email, fields } },
      } : {}),
    };
    const expectedVersion = expectedUpdatedAt ? new Date(expectedUpdatedAt)
      : Object.keys(serviceEndUpdate).length ? existing.updatedAt : undefined;
    const saveProperty = async (db: Pick<Prisma.TransactionClient, 'property'>) => {
      try {
        return await db.property.update({
          where: { id, deletedAt: null, ...(expectedVersion ? { updatedAt: expectedVersion } : {}) },
          data: update,
          ...(managementCompanyName !== undefined ? { include: { managementCompany: true } } : {}),
        });
      } catch (error) {
        if (expectedVersion && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new ConflictException('This property changed elsewhere. Reopen the record and try again.');
        }
        throw error;
      }
    };
    if (contacts === undefined && waterBodies === undefined) return saveProperty(this.prisma);

    if (contacts !== undefined) {
      const normalizedEmails = contacts.map((contact) =>
        contact.email.trim().toLowerCase(),
      );

      if (!contacts.some((contact) => contact.role === 'PROPERTY_MANAGER')) {
        throw new BadRequestException(
          'At least one Property Manager contact is required.',
        );
      }

      if (new Set(normalizedEmails).size !== normalizedEmails.length) {
        throw new BadRequestException(
          'Contact email addresses cannot be duplicated.',
        );
      }

      if (contacts.filter((contact) => contact.isPrimary).length !== 1) {
        throw new BadRequestException('Exactly one contact must be primary.');
      }

      const existingContactIds = new Set(
        existing.contacts.map((relation) => relation.contactId),
      );

      if (
        contacts.some(
          (contact) =>
            contact.contactId && !existingContactIds.has(contact.contactId),
        )
      ) {
        throw new BadRequestException(
          'One or more contacts do not belong to this property.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await saveProperty(tx);

      if (contacts !== undefined) {
        await tx.propertyContact.deleteMany({
          where: { propertyId: id },
        });

        for (const contact of contacts) {
          let contactId = contact.contactId;

          if (contactId) {
            await tx.contact.update({
              where: { id: contactId },
              data: {
                firstName: contact.firstName?.trim() || null,
                lastName: contact.lastName?.trim() || null,
                email: contact.email.trim().toLowerCase(),
                phone: contact.phone?.trim() || null,
              },
            });
          } else {
            const createdContact = await tx.contact.create({
              data: {
                firstName: contact.firstName?.trim() || null,
                lastName: contact.lastName?.trim() || null,
                email: contact.email.trim().toLowerCase(),
                phone: contact.phone?.trim() || null,
              },
            });
            contactId = createdContact.id;
          }

          await tx.propertyContact.create({
            data: {
              propertyId: id,
              contactId,
              role: contact.role,
              isPrimary: contact.isPrimary ?? false,
            },
          });
        }
      }

      if (waterBodies !== undefined) {
        const retainedIds = waterBodies.flatMap(body => body.id ? [body.id] : []);
        if (retainedIds.length) {
          const ownedCount = await tx.waterBody.count({ where: { propertyId: id, id: { in: retainedIds } } });
          if (ownedCount !== retainedIds.length) {
            throw new BadRequestException('One or more water bodies are duplicated or do not belong to this property.');
          }
        }
        await tx.waterBody.deleteMany({
          where: { propertyId: id, ...(retainedIds.length ? { id: { notIn: retainedIds } } : {}) },
        });

        const created: Prisma.WaterBodyCreateManyInput[] = [];
        for (const body of waterBodies) {
          const values = {
            name: body.name.trim(),
            technicianName: body.technicianName?.trim() || null,
            type: body.type,
            size: body.size ?? null,
            gallons: body.gallons ?? null,
          };
          if (body.id) {
            await tx.waterBody.update({ where: { id: body.id, propertyId: id }, data: { ...values, active: body.active } });
          } else {
            created.push({ ...values, propertyId: id, active: body.active ?? true });
          }
        }
        if (created.length) await tx.waterBody.createMany({ data: created });
      }
    });

    if (waterBodies !== undefined) {
      try {
        await this.provisionSharePointFolder(id);
      } catch (error) {
        this.logger.error(
          `SharePoint water body folders could not be synchronized for property ${id}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }

    return this.findOne(id);
  }

  async remove(id: string) {
    const existing = await this.prisma.property.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException(
        `No se encontró la propiedad activa con id ${id}`,
      );
    }

    return this.prisma.property.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  async restore(id: string) {
    const existing = await this.prisma.property.findFirst({
      where: { id, deletedAt: { not: null } },
    });

    if (!existing) {
      throw new NotFoundException(
        `No se encontró la propiedad eliminada con id ${id}`,
      );
    }

    const activeProperties = await this.prisma.property.findMany({
      where: { deletedAt: null },
      select: { name: true, addressLine1: true, city: true, state: true, zipCode: true },
    });
    const duplicate = activeProperties.find((property) =>
      this.samePropertyAddress(existing, property),
    );
    if (duplicate) {
      throw new BadRequestException(
        `A property with this address already exists: "${duplicate.name}". Open the existing record instead of restoring a duplicate.`,
      );
    }

    return this.prisma.property.update({
      where: { id },
      data: { deletedAt: null },
    });
  }

  async removePermanently(id: string) {
    const existing = await this.prisma.property.findFirst({
      where: { id, deletedAt: { not: null } },
    });

    if (!existing) {
      throw new NotFoundException(
        `No se encontró la propiedad eliminada con id ${id}`,
      );
    }

    return this.prisma.property.delete({
      where: { id },
    });
  }
}
