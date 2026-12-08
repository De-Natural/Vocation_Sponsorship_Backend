/**
 * Typed application configuration, loaded once at boot from env vars.
 * Validates required values and, in development, auto-generates an
 * ephemeral RS256 keypair when JWT keys are not supplied.
 */
import { createHash, generateKeyPairSync } from 'crypto';

export type ProviderMode = 'stub' | 'live';

export interface AppConfig {
  nodeEnv: string;
  isProd: boolean;
  port: number;
  frontendUrl: string;
  apiUrl: string;

  databaseUrl: string;
  redisUrl: string;

  jwt: {
    privateKey: string;
    publicKey: string;
    accessTtl: string; // e.g. "15m"
    refreshTtlSeconds: number;
  };

  providerMode: ProviderMode;

  stripe: { secretKey: string; publishableKey: string; webhookSecret: string };
  paystack: { secretKey: string };
  aws: {
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
    region: string;
  };
  cloudinaryUrl: string;
  email: {
    resendApiKey: string;
    from: string;
    /** SMTP server (Gmail, Zoho, Resend SMTP, …). Emails are only logged when host is empty. */
    smtp: { host: string; port: number; secure: boolean; user: string; pass: string };
  };
  /** Termii SMS (phone OTP). Codes are only logged when apiKey is empty. */
  sms: { termiiApiKey: string; termiiSenderId: string; termiiChannel: string };
  /** Student withdrawals. Live Paystack transfers need PAYOUT_MODE=live + PAYSTACK_SECRET_KEY. */
  payouts: { live: boolean; minCents: number; maxCents: number; dailyMaxCents: number };

  /** Signs the short-lived links to private files kept on this server. */
  fileSigningSecret: string;

  defaults: {
    minGiftCents: number;
    platformFeePercent: number;
  };

  /**
   * Optional frozen "now". The seed data and the frontend treat
   * 2026-08-18 as the present, so overdue-bill logic must reckon against
   * the same instant to stay consistent in the demo. When null the real
   * system clock is used. Token expiry always uses the real clock.
   */
  clock: { nowOverride: Date | null };
}

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/** Decode a key that may be provided with escaped newlines on one line. */
function decodeKey(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

let cached: AppConfig | null = null;

export function loadConfig(): AppConfig {
  if (cached) return cached;

  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';

  // ─── JWT keys ───
  let privateKey = process.env.JWT_PRIVATE_KEY
    ? decodeKey(process.env.JWT_PRIVATE_KEY)
    : '';
  let publicKey = process.env.JWT_PUBLIC_KEY
    ? decodeKey(process.env.JWT_PUBLIC_KEY)
    : '';

  if (!privateKey || !publicKey) {
    if (isProd) {
      throw new Error(
        'JWT_PRIVATE_KEY and JWT_PUBLIC_KEY are required in production.',
      );
    }
    // Dev convenience: generate an ephemeral RS256 pair (rotates each boot).
    const pair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
    // eslint-disable-next-line no-console
    console.warn(
      '⚠  JWT keys not set — generated an ephemeral RS256 keypair (dev only). ' +
        'Tokens will invalidate on restart.',
    );
  }

  const providerMode: ProviderMode =
    process.env.PROVIDER_MODE === 'live' ? 'live' : 'stub';

  const paystackKey = process.env.PAYSTACK_SECRET_KEY ?? '';
  const payoutsLive = process.env.PAYOUT_MODE === 'live';

  // Gifts can't be pretend on a real site, and real money must never leave
  // while gifts are pretend.
  if (isProd && !process.env.REDIS_URL) {
    throw new Error('REDIS_URL is required in production.');
  }
  if (isProd && providerMode !== 'live') {
    throw new Error('PROVIDER_MODE must be "live" in production.');
  }
  if (payoutsLive && (providerMode !== 'live' || !paystackKey.startsWith('sk_live_'))) {
    throw new Error(
      'PAYOUT_MODE=live needs PROVIDER_MODE=live and a live Paystack key (sk_live_...).',
    );
  }

  cached = {
    nodeEnv,
    isProd,
    port: parseInt(process.env.PORT ?? '4000', 10),
    frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3000',
    apiUrl: process.env.API_URL ?? 'http://localhost:4000',

    databaseUrl: required('DATABASE_URL', process.env.DATABASE_URL),
    redisUrl: process.env.REDIS_URL ?? '',

    jwt: {
      privateKey,
      publicKey,
      accessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
      refreshTtlSeconds: parseInt(
        process.env.JWT_REFRESH_TTL_SECONDS ?? '604800',
        10,
      ),
    },

    providerMode,

    stripe: {
      secretKey: process.env.STRIPE_SECRET_KEY ?? '',
      publishableKey: process.env.STRIPE_PUBLISHABLE_KEY ?? '',
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    },
    paystack: {
      secretKey: paystackKey,
    },
    aws: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? '',
      bucket: process.env.AWS_S3_BUCKET ?? '',
      region: process.env.AWS_REGION ?? 'us-east-1',
    },
    cloudinaryUrl: process.env.CLOUDINARY_URL ?? '',
    email: {
      resendApiKey: process.env.RESEND_API_KEY ?? '',
      from:
        process.env.EMAIL_FROM ??
        'Vocation Sponsorship <no-reply@vocationsponsorship.org>',
      smtp: {
        host: process.env.SMTP_HOST ?? '',
        port: parseInt(process.env.SMTP_PORT ?? '465', 10),
        secure: (process.env.SMTP_SECURE ?? 'true') !== 'false',
        user: process.env.SMTP_USER ?? '',
        pass: process.env.SMTP_PASS ?? '',
      },
    },
    sms: {
      termiiApiKey: process.env.TERMII_API_KEY ?? '',
      termiiSenderId: process.env.TERMII_SENDER_ID ?? 'N-Alert',
      // "dnd" reaches numbers on Do-Not-Disturb (needed for OTPs in Nigeria).
      termiiChannel: process.env.TERMII_CHANNEL ?? 'dnd',
    },
    payouts: {
      live: payoutsLive,
      // Amounts in kobo (NGN cents).
      minCents: parseInt(process.env.PAYOUT_MIN_CENTS ?? '100000', 10), // ₦1,000
      maxCents: parseInt(process.env.PAYOUT_MAX_CENTS ?? '50000000', 10), // ₦500,000 per withdrawal
      dailyMaxCents: parseInt(process.env.PAYOUT_DAILY_MAX_CENTS ?? '100000000', 10), // ₦1,000,000 per day
    },

    fileSigningSecret: createHash('sha256').update(`files:${privateKey}`).digest('hex'),

    defaults: {
      minGiftCents: parseInt(process.env.MIN_GIFT_CENTS ?? '100000', 10),
      platformFeePercent: parseFloat(process.env.PLATFORM_FEE_PERCENT ?? '5'),
    },

    clock: {
      nowOverride: process.env.NOW_OVERRIDE
        ? new Date(process.env.NOW_OVERRIDE)
        : null,
    },

  };

  return cached;
}

/** Injection token for the loaded config. */
export const APP_CONFIG = 'APP_CONFIG';
