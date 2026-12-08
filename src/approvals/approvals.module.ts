import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import { NotificationsService } from '../notifications/notifications.module.js';
import { SettingsService } from '../settings/settings.service.js';

const MIN_BIOGRAPHY = 100; // same as the sign-up form

interface Approvable {
  id: string;
  userId: string;
  fullName: string;
  user: { email: string };
}

/** Making a student's profile public, by an admin or by auto-approve. */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
  ) {}

  /** `adminId` null = auto-approve, shown as a system action in the log. */
  async approve(profile: Approvable, adminId: string | null): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.religiousProfile.update({
        where: { id: profile.id },
        data: { verificationState: 'VERIFIED', rejectionReason: null },
      }),
      this.prisma.user.update({
        where: { id: profile.userId },
        data: { isApproved: true, isSuspended: false },
      }),
      this.prisma.adminAction.create({
        data: {
          actorId: adminId,
          actorLabel: adminId ? undefined : 'Auto-approve (system)',
          targetUserId: profile.userId,
          targetLabel: profile.fullName,
          action: 'VERIFY_PROFILE',
          reason: adminId ? undefined : 'Auto-approve was switched on',
        },
      }),
    ]);
    await this.notifications.notify({
      userId: profile.userId,
      type: 'PROFILE_APPROVED',
      title: 'Your profile is verified',
      body: 'Your profile is now live and visible to sponsors. Thank you!',
    });
    await this.notifications.sendEmail({
      to: profile.user.email,
      template: 'profile-approved',
      subject: 'Your Vocation Sponsorship profile is verified',
      data: { name: profile.fullName },
    });
  }

  /**
   * While an admin has auto-approve on, a waiting student goes live once
   * their email is verified and their biography and a document are in.
   */
  async autoApproveIfReady(profileId: string): Promise<void> {
    if (!(await this.settings.effective()).autoApprove) return;
    const profile = await this.prisma.religiousProfile.findUnique({
      where: { id: profileId },
      include: { user: true, _count: { select: { verificationDocs: true } } },
    });
    if (
      profile?.verificationState === 'PENDING' &&
      profile.user.isVerified &&
      !profile.user.isSuspended &&
      profile.biography.trim().length >= MIN_BIOGRAPHY &&
      profile._count.verificationDocs > 0
    ) {
      await this.approve(profile, null);
    }
  }
}

@Global()
@Module({ providers: [ApprovalsService], exports: [ApprovalsService] })
export class ApprovalsModule {}
