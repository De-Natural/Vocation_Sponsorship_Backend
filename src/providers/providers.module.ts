import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/configuration.js';
import { STORAGE_PROVIDER } from './storage/storage.interface.js';
import { LocalStorageProvider } from './storage/local-storage.provider.js';
import { CloudStorageProvider } from './storage/cloud-storage.provider.js';
import { ResendEmailProvider } from './email/resend-email.provider.js';
import { StripeGateway } from './payments/stripe-gateway.provider.js';
import { PaystackGateway } from './payments/paystack-gateway.provider.js';
import { EMAIL_PROVIDER } from './email/email.interface.js';
import { StubEmailProvider } from './email/stub-email.provider.js';
import { SmtpEmailProvider } from './email/smtp-email.provider.js';
import { SMS_PROVIDER } from './sms/sms.interface.js';
import { TermiiSmsProvider } from './sms/termii-sms.provider.js';
import { StubSmsProvider } from './sms/stub-sms.provider.js';
import { PAYOUT_PROVIDER } from './payouts/payout.interface.js';
import { PaystackPayoutProvider } from './payouts/paystack-payout.provider.js';
import { StubPayoutProvider } from './payouts/stub-payout.provider.js';
import {
  PAYSTACK_GATEWAY,
  STRIPE_GATEWAY,
} from './payments/gateway.interface.js';
import { StubGateway } from './payments/stub-gateway.provider.js';

/**
 * Binds each outside service to its real or simulated version.
 *
 *   payments → real when PROVIDER_MODE=live, otherwise simulated
 *   payouts  → real only when PAYOUT_MODE=live (checked in configuration.ts)
 *   email, SMS, file storage → real as soon as their keys are set
 */
@Global()
@Module({
  providers: [
    {
      provide: STORAGE_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        const local = new LocalStorageProvider(config);
        return config.aws.bucket || config.cloudinaryUrl
          ? new CloudStorageProvider(config, local)
          : local;
      },
    },
    {
      provide: EMAIL_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        if (config.email.resendApiKey) {
          return new ResendEmailProvider(config.email.resendApiKey, config.email.from);
        }
        if (config.email.smtp.host) {
          return new SmtpEmailProvider(config.email.smtp, config.email.from);
        }
        return new StubEmailProvider();
      },
    },
    {
      provide: SMS_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.sms.termiiApiKey
          ? new TermiiSmsProvider(config.sms.termiiApiKey, config.sms.termiiSenderId, config.sms.termiiChannel)
          : new StubSmsProvider(),
    },
    {
      provide: PAYOUT_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        // Real money only when explicitly switched on.
        config.payouts.live
          ? new PaystackPayoutProvider(config.paystack.secretKey)
          : new StubPayoutProvider(),
    },
    {
      provide: STRIPE_GATEWAY,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        return config.providerMode === 'live'
          ? new StripeGateway(config.stripe)
          : // Stripe is optional: offered only once its keys are set, so
            // test mode shows the same choices as the real site will.
            new StubGateway('STRIPE', !!(config.stripe.secretKey && config.stripe.publishableKey));
      },
    },
    {
      provide: PAYSTACK_GATEWAY,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        return config.providerMode === 'live'
          ? new PaystackGateway(config.paystack.secretKey)
          : new StubGateway('PAYSTACK');
      },
    },
  ],
  exports: [
    STORAGE_PROVIDER,
    EMAIL_PROVIDER,
    SMS_PROVIDER,
    PAYOUT_PROVIDER,
    STRIPE_GATEWAY,
    PAYSTACK_GATEWAY,
  ],
})
export class ProvidersModule {}
