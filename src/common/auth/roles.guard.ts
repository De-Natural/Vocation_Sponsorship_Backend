import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../../generated/prisma/client.js';
import type { Request } from 'express';
import { AppException } from '../http/app-exception.js';
import { ROLES_KEY } from './decorators.js';
import { AuthUser } from './jwt-payload.js';
import { isSuperAdmin } from './staff.js';

/**
 * Enforces @Roles(...) on a route. Runs after JwtAuthGuard, so
 * `req.user` is already populated. Suspended accounts never reach here:
 * suspending someone revokes their tokens, and JwtAuthGuard refuses them.
 *
 * SUPERADMIN inherits every ADMIN route, so @Roles('ADMIN') also admits it.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const user = req.user;
    if (!user) {
      throw AppException.unauthorized();
    }
    const allowed =
      required.includes(user.role) ||
      (isSuperAdmin(user.role) && required.includes('ADMIN'));
    if (!allowed) {
      throw AppException.forbidden(
        'Your account role does not have access to this resource',
      );
    }
    return true;
  }
}
