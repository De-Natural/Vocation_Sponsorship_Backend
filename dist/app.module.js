var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { createObserveModule } from '@nestjs/observe';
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
import { JwtAuthGuard } from './common/auth/jwt-auth.guard.js';
import { RolesGuard } from './common/auth/roles.guard.js';
import { RateLimitGuard } from './common/auth/rate-limit.guard.js';
import { MaintenanceGuard } from './common/auth/maintenance.guard.js';
import { ResponseInterceptor } from './common/http/response.interceptor.js';
import { AllExceptionsFilter } from './common/http/all-exceptions.filter.js';
export const { ObserveModule, ObserveInstrument } = createObserveModule();
let AppModule = class AppModule {
};
AppModule = __decorate([
    Module({
        imports: [
            ObserveModule.forRoot({
                appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
                appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
                serviceId: 'vocation-sponsorship-backend',
            }),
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
], AppModule);
export { AppModule };
//# sourceMappingURL=app.module.js.map