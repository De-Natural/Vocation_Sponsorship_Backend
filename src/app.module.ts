import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { createObserveModule } from '@nestjs/observe';

// Infrastructure (all @Global)
import { ConfigModule } from './config/config.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RedisModule } from './redis/redis.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OtpModule } from './otp/otp.service.js';
import { WithdrawalsModule } from './withdrawals/withdrawals.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { AggregationModule } from './aggregation/aggregation.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { SettingsModule } from './settings/settings.module.js';

// Feature modules
import { AuthModule } from './auth/auth.module.js';
import { ReligiousModule } from './religious/religious.module.js';
import { BillsModule } from './bills/bills.module.js';
import { AdminModule } from './admin/admin.module.js';
import { SuperAdminModule } from './superadmin/superadmin.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { SponsorsModule } from './sponsors/sponsors.module.js';
import { MessagesModule } from './messages/messages.module.js';
import { InquiriesModule } from './inquiries/inquiries.module.js';
import { JobsModule } from './jobs/jobs.module.js';

// Global guards / interceptor / filter
import { JwtAuthGuard } from './common/auth/jwt-auth.guard.js';
import { RolesGuard } from './common/auth/roles.guard.js';
import { RateLimitGuard } from './common/auth/rate-limit.guard.js';
import { MaintenanceGuard } from './common/auth/maintenance.guard.js';
import { ResponseInterceptor } from './common/http/response.interceptor.js';
import { AllExceptionsFilter } from './common/http/all-exceptions.filter.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

/**
 * Root module — wires the whole application.
 *
 * The three global guards run in the order they are registered:
 *   1. JwtAuthGuard   — authenticates the Bearer token (skips @Public)
 *   2. MaintenanceGuard — 503 for non-staff while maintenance mode is on
 *   3. RolesGuard     — enforces @Roles(...) role checks
 *   4. RateLimitGuard — applies @RateLimit(...) Redis counters
 * The ResponseInterceptor wraps every result in the success envelope and
 * the AllExceptionsFilter renders every error into the error envelope.
 *
 * ScheduleModule.forRoot() activates the @Cron sweeps declared in JobsService
 * (overdue bills, token cleanup, recurring charges).
 */
@Module({
  imports: [
    // Monitoring. Sends nothing until `npx @nestjs/observe link` is run.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'vocation-sponsorship-backend',
    }),
    // Infrastructure
    ConfigModule,
    PrismaModule,
    RedisModule,
    ProvidersModule,
    NotificationsModule,
    OtpModule,
    UploadsModule,
    AggregationModule,
    SettingsModule,
    ApprovalsModule,
    ScheduleModule.forRoot(),

    // Features
    AuthModule,
    ReligiousModule,
    BillsModule,
    AdminModule,
    SuperAdminModule,
    PaymentsModule,
    SponsorsModule,
    MessagesModule,
    InquiriesModule,
    JobsModule,
    WithdrawalsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
