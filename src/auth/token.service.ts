import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '../generated/prisma/client.js';
import { randomUUID } from 'crypto';
import { APP_CONFIG, type AppConfig } from '../config/configuration.js';
import { RedisService } from '../redis/redis.module.js';
import { JwtPayload } from '../common/auth/jwt-payload.js';
import { AppException } from '../common/http/app-exception.js';

const ROTATION_GRACE_SECONDS = 15;

/**
 * Seconds in a JWT lifetime such as "15m", "2h", "900" or "30s". Unknown
 * formats give a day, which is longer than any access token here lives.
 */
export function ttlToSeconds(ttl: string): number {
  const m = /^(\d+)\s*([smhd]?)$/.exec(ttl.trim());
  if (!m) return 86_400;
  const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86_400 }[m[2]] ?? 1;
  return parseInt(m[1], 10) * unit;
}

/**
 * Issues RS256 access tokens (15m) and opaque refresh tokens stored in
 * Redis with a 7-day TTL, rotated on every use (PRD §5.1). Refresh
 * tokens are keyed `refresh:<userId>:<tokenId>` so logout can revoke all.
 */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private refreshKey(userId: string, tokenId: string): string {
    return `refresh:${userId}:${tokenId}`;
  }

  async signAccessToken(user: Pick<User, 'id' | 'role' | 'isApproved'>): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      role: user.role,
      isApproved: user.isApproved,
      type: 'access',
    };
    return this.jwt.signAsync(payload, {
      privateKey: this.config.jwt.privateKey,
      algorithm: 'RS256',
      expiresIn: this.config.jwt.accessTtl as '15m',
    });
  }

  /** Create + persist a new refresh token; returns the opaque value. */
  async issueRefreshToken(userId: string): Promise<string> {
    const tokenId = randomUUID();
    const secret = randomUUID();
    const value = `${tokenId}.${secret}`;
    await this.redis.set(
      this.refreshKey(userId, tokenId),
      secret,
      this.config.jwt.refreshTtlSeconds,
    );
    // Prefix with userId so we can locate it on refresh without decoding.
    return `${userId}.${value}`;
  }

  /**
   * Validate a refresh token, rotate it (delete old, issue new), and
   * return the new token. Throws if invalid/expired/reused.
   */
  async rotateRefreshToken(raw: string): Promise<{ userId: string; refreshToken: string }> {
    const parts = typeof raw === 'string' ? raw.split('.') : [];
    if (parts.length !== 3) {
      throw AppException.unauthorized('Invalid refresh token');
    }
    const [userId, tokenId, secret] = parts;
    const stored = await this.redis.get(this.refreshKey(userId, tokenId));
    if (stored === secret) {
      // Rotate. The old token still works for a few seconds, so two browser
      // tabs opened at the same moment don't sign each other out.
      await this.redis.set(
        this.refreshKey(userId, tokenId),
        `used:${secret}`,
        ROTATION_GRACE_SECONDS,
      );
    } else if (stored !== `used:${secret}`) {
      throw AppException.unauthorized('Refresh token expired or reused');
    }
    const refreshToken = await this.issueRefreshToken(userId);
    return { userId, refreshToken };
  }

  /**
   * Revoke every stored refresh token except those belonging to `keepUserIds`
   * (maintenance mode signs everyone but the Super-Admin out). Returns how many
   * sessions were ended. Access tokens still live up to 15 min, but the
   * maintenance guard refuses them meanwhile.
   */
  async revokeAllExcept(keepUserIds: Set<string>): Promise<number> {
    return this.redis.deleteMatching(
      'refresh:',
      (k) => !keepUserIds.has(k.split(':')[1] ?? ''),
    );
  }

  /**
   * Sign one person out everywhere (after a password reset, suspension or
   * deletion). Refresh tokens are deleted, and access tokens already handed
   * out stop working at once instead of living out their 15 minutes: the
   * JWT guard refuses any issued before this moment (see {@link isAccessRevoked}).
   */
  async revokeAllFor(userId: string): Promise<void> {
    await this.redis.set(
      this.revokedKey(userId),
      String(Math.floor(Date.now() / 1000)),
      // Long enough to outlive every access token issued before now.
      ttlToSeconds(this.config.jwt.accessTtl) + 60,
    );
    await this.redis.deleteMatching(`refresh:${userId}:`, () => true);
  }

  /**
   * True when the person was signed out everywhere after this access token
   * was issued. `iat` is in whole seconds, so a token issued in the same
   * second as the sign-out still passes; a suspended or deleted account
   * can't get a new token anyway (sign-in and refresh refuse it).
   */
  async isAccessRevoked(userId: string, issuedAt: number | undefined): Promise<boolean> {
    const revokedAt = await this.redis.get(this.revokedKey(userId));
    if (!revokedAt) return false;
    return issuedAt === undefined || issuedAt < Number(revokedAt);
  }

  private revokedKey(userId: string): string {
    return `revoked:${userId}`;
  }

  /** Revoke a single refresh token (logout). */
  async revokeRefreshToken(raw: string): Promise<void> {
    const parts = raw.split('.');
    if (parts.length !== 3) return;
    const [userId, tokenId] = parts;
    await this.redis.del(this.refreshKey(userId, tokenId));
  }
}
