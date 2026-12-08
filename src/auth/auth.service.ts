import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, Role, User } from '../generated/prisma/client.js';
import bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.module.js';
import { APP_CONFIG, type AppConfig } from '../config/configuration.js';
import { AppException } from '../common/http/app-exception.js';
import { roleFromApi, stageFromApi } from '../common/serializers/enum-maps.js';
import { slugify, computeProfileCompletion } from '../common/utils/profile.js';
import { NotificationsService } from '../notifications/notifications.module.js';
import { TokenService } from './token.service.js';
import {
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
} from './auth.dto.js';
import { isStaff, isSuperAdmin } from '../common/auth/staff.js';
import { SettingsService } from '../settings/settings.service.js';
import { MAINTENANCE_MESSAGE } from '../common/auth/maintenance.guard.js';
import { OtpService } from '../otp/otp.service.js';

const BCRYPT_COST = 12;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1h reset

export type UserWithProfiles = Prisma.UserGetPayload<{
  include: { religiousProfile: true; sponsorProfile: true };
}>;

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly otp: OtpService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ─────────────────────────── Register ───────────────────────────
  async register(input: RegisterInput): Promise<{ userId: string; role: Role }> {
    const email = input.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw AppException.conflict('An account with this email already exists', 'EMAIL_TAKEN');
    }

    const role = roleFromApi[input.role]; // 'student'|'sponsor' → RELIGIOUS|SPONSOR
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    const { anonymousDefault } = await this.settings.effective();

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          role,
          // Sponsors are usable immediately once email-verified;
          // students require admin approval before going public.
          isApproved: false,
          isVerified: false,
        },
      });

      if (role === 'RELIGIOUS') {
        const completion = computeProfileCompletion({
          formationStage: input.formationStage,
          congregationName: input.congregation,
          schoolName: input.school,
          country: input.country,
        });
        await tx.religiousProfile.create({
          data: {
            userId: created.id,
            slug: await this.uniqueSlug(tx, slugify(input.fullName)),
            fullName: input.fullName,
            formationStage: stageFromApi[input.formationStage!],
            congregationName: input.congregation!,
            schoolName: input.school!,
            country: input.country ?? '',
            verificationState: 'PENDING',
            profileCompletion: completion,
          },
        });
      } else {
        await tx.sponsorProfile.create({
          data: {
            userId: created.id,
            fullName: input.fullName,
            country: input.country ?? '',
            // Platform default (admin setting); the sponsor can change it later.
            anonymousByDefault: anonymousDefault,
          },
        });
      }
      return created;
    });

    // Email verification token + email
    await this.sendVerificationEmail(user, input.fullName);

    return { userId: user.id, role: user.role };
  }

  // ─────────────────────────── Login ───────────────────────────
  async login(input: LoginInput): Promise<{ user: UserWithProfiles; tokens: AuthTokens }> {
    const email = input.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { religiousProfile: true, sponsorProfile: true },
    });

    // Constant-ish message to avoid leaking which emails exist.
    if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) {
      throw AppException.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }
    if (user.isSuspended) {
      throw AppException.forbidden('This account has been suspended', 'ACCOUNT_SUSPENDED');
    }
    // The email must be confirmed once, with the code sent at sign-up.
    if (!user.isVerified) {
      throw AppException.forbidden(
        'Please verify your email address first. Enter the 6-digit code we sent you.',
        'EMAIL_NOT_VERIFIED',
      );
    }
    // If the sign-in page sent a role tab, it must match. Staff share the
    // "admin" tab, so a super-admin may sign in from it too.
    const tabRole = input.role ? roleFromApi[input.role] : undefined;
    const tabMatches =
      !tabRole ||
      tabRole === user.role ||
      (isStaff(tabRole) && isStaff(user.role));
    if (!tabMatches) {
      throw AppException.forbidden(
        'This account is not registered for the selected role',
        'ROLE_MISMATCH',
      );
    }

    // Maintenance: only the Super-Admin may sign in (admins included in the lockout).
    await this.assertNotInMaintenance(user.role);

    const tokens = await this.issueTokens(user);
    // "Last active" for staff monitoring (best effort).
    await this.prisma.user
      .update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
      .catch(() => undefined);
    return { user, tokens };
  }

  // ─────────────────────────── Refresh ───────────────────────────
  async refresh(rawRefreshToken: string): Promise<AuthTokens & { role: Role; user: UserWithProfiles }> {
    const { userId, refreshToken } =
      await this.tokens.rotateRefreshToken(rawRefreshToken);
    // Profiles included so the response can carry the session profile and
    // the browser doesn't need a second round trip to /me on every load.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { religiousProfile: true, sponsorProfile: true },
    });
    if (!user || user.isSuspended) {
      throw AppException.unauthorized('Account no longer active');
    }
    // Maintenance: a non-Super-Admin session ends here (the controller clears cookies).
    try {
      await this.assertNotInMaintenance(user.role);
    } catch (err) {
      await this.tokens.revokeRefreshToken(refreshToken);
      throw err;
    }
    const accessToken = await this.tokens.signAccessToken(user);
    return { accessToken, refreshToken, role: user.role, user };
  }

  /** 503 MAINTENANCE_MODE for everyone but the Super-Admin while maintenance is on. */
  private async assertNotInMaintenance(role: Role): Promise<void> {
    const { maintenanceMode, maintenanceMessage } = await this.settings.effective();
    if (maintenanceMode && !isSuperAdmin(role)) {
      throw AppException.serviceUnavailable(
        maintenanceMessage || MAINTENANCE_MESSAGE,
        'MAINTENANCE_MODE',
      );
    }
  }

  // ─────────────────────────── Logout ───────────────────────────
  async logout(rawRefreshToken?: string): Promise<void> {
    if (rawRefreshToken) {
      await this.tokens.revokeRefreshToken(rawRefreshToken);
    }
  }

  // ─────────────────────────── Resend verification ───────────────────────────
  async resendVerification(rawEmail: string): Promise<void> {
    const email = rawEmail.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Succeed silently for unknown or already-verified emails — never reveal
    // which addresses have accounts.
    if (!user || user.isVerified) return;
    await this.sendVerificationEmail(user);
  }

  // ─────────────────────────── Forgot / reset ───────────────────────────
  async forgotPassword(input: ForgotPasswordInput): Promise<void> {
    const email = input.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Always succeed silently — never reveal whether the email exists.
    if (!user) return;

    const token = randomUUID() + randomUUID();
    await this.prisma.emailToken.create({
      data: {
        userId: user.id,
        token: hashToken(token), // only a hash is stored
        purpose: 'reset-password',
        expires: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });
    const link = `${this.config.frontendUrl}/reset-password?token=${token}`;
    await this.notifications.sendEmail({
      to: user.email,
      template: 'password-reset',
      subject: 'Reset your Vocation Sponsorship password',
      data: { link, expiresInMinutes: 60 },
    });
  }

  async resetPassword(input: ResetPasswordInput): Promise<void> {
    const record = await this.prisma.emailToken.findUnique({
      where: { token: hashToken(input.token) },
    });
    if (
      !record ||
      record.purpose !== 'reset-password' ||
      record.usedAt ||
      record.expires < new Date()
    ) {
      throw AppException.badRequest('Invalid or expired reset link', 'INVALID_TOKEN');
    }
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    await this.prisma.$transaction(async (tx) => {
      const claim = await tx.emailToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claim.count !== 1) {
        throw AppException.badRequest('Invalid or expired reset link', 'INVALID_TOKEN');
      }
      // Any other reset link sent earlier stops working too.
      await tx.emailToken.updateMany({
        where: { userId: record.userId, purpose: 'reset-password', usedAt: null },
        data: { usedAt: new Date() },
      });
      // The link reached their inbox, so it also proves the email address.
      await tx.user.update({
        where: { id: record.userId },
        data: { passwordHash, isVerified: true },
      });
    });
    // Sign out every device that was using the old password.
    await this.tokens.revokeAllFor(record.userId);
  }

  // ─────────────────────────── me ───────────────────────────
  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { religiousProfile: true, sponsorProfile: true },
    });
    if (!user) throw AppException.notFound('User not found');
    return user;
  }

  // ─────────────────────────── helpers ───────────────────────────
  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await this.tokens.signAccessToken(user);
    const refreshToken = await this.tokens.issueRefreshToken(user.id);
    return { accessToken, refreshToken };
  }

  /** Email a 6-digit code; the user types it in during sign-up. */
  private async sendVerificationEmail(user: User, name?: string): Promise<void> {
    const code = await this.otp.issue({ userId: user.id, purpose: 'email-verify', target: user.email });
    await this.notifications.sendEmail({
      to: user.email,
      template: 'email-otp',
      subject: `${code} is your Vocation Sponsorship verification code`,
      data: { code, name, expiresInMinutes: 10 },
    });
  }

  // ─────────────────────────── Verify email with a code ───────────────────────────
  async verifyEmailOtp(rawEmail: string, code: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: rawEmail.toLowerCase().trim() },
      include: { religiousProfile: true },
    });
    // Same answer for unknown emails as for a wrong code.
    if (!user) throw AppException.badRequest('Incorrect code.', 'OTP_INVALID');
    if (user.isVerified) return;
    await this.otp.verify({ userId: user.id, purpose: 'email-verify', code });
    await this.prisma.user.update({ where: { id: user.id }, data: { isVerified: true } });
    if (user.religiousProfile) {
      await this.notifyAdminsNewSubmission(user.religiousProfile.fullName);
    }
  }

  private async notifyAdminsNewSubmission(studentName: string): Promise<void> {
    const admins = await this.prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPERADMIN'] }, isSuspended: false },
      select: { id: true, email: true },
    });
    await Promise.all(
      admins.map((a) =>
        this.notifications.sendEmail({
          to: a.email,
          template: 'new-student-submission',
          subject: 'New student profile awaiting verification',
          data: {
            studentName,
            submittedAt: new Date().toISOString(),
            link: `${this.config.frontendUrl}/dashboard/admin/verifications`,
          },
        }),
      ),
    );
  }

  private async uniqueSlug(
    tx: Pick<PrismaService, 'religiousProfile'>,
    base: string,
  ): Promise<string> {
    let slug = base || 'student';
    let n = 1;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const exists = await tx.religiousProfile.findUnique({ where: { slug } });
      if (!exists) return slug;
      n += 1;
      slug = `${base}-${n}`;
    }
  }
}
