import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SuperAdminController } from './superadmin.controller.js';
import { SuperAdminService } from './superadmin.service.js';

/**
 * Super-Admin oversight — staff management (create / suspend / delete
 * admins), a directory of every student & sponsor, and the audit log.
 * Every route is @Roles('SUPERADMIN'); SUPERADMIN also inherits every
 * @Roles('ADMIN') route through the RolesGuard.
 */
@Module({
  imports: [AuthModule],
  controllers: [SuperAdminController],
  providers: [SuperAdminService],
})
export class SuperAdminModule {}
