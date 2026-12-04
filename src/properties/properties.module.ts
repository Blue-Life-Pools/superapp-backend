import { Module } from '@nestjs/common';
import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { SharePointService } from '../sharepoint/sharepoint.service';
import { MicrosoftGraphService } from '../microsoft-graph/microsoft-graph.service';
import { EmailDraftsService } from '../email-drafts/email-drafts.service';
import { PropertyRegistrationAlertsService } from './property-registration-alerts.service';

@Module({
  controllers: [PropertiesController],
  providers: [
    PropertiesService,
    SharePointService,
    MicrosoftGraphService,
    EmailDraftsService,
    PropertyRegistrationAlertsService,
  ],
})
export class PropertiesModule {}
