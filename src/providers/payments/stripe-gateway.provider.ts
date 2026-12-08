import Stripe from 'stripe';
import type {
  ChargeInput,
  GatewayPayment,
  IntentResult,
  PaymentGateway,
  SavedCard,
} from './gateway.interface.js';
import { fromStripeAmount, toStripeAmount } from './currencies.js';

const idOf = (v: string | { id: string } | null | undefined) =>
  typeof v === 'string' ? v : v?.id;

/** Stripe PaymentIntents: cards from abroad, in the donor's own currency. */
export class StripeGateway implements PaymentGateway {
  readonly name = 'STRIPE' as const;
  readonly simulated = false;
  readonly available: boolean;
  private readonly stripe: Stripe;

  constructor(
    private readonly keys: {
      secretKey: string;
      webhookSecret: string;
      publishableKey: string;
    },
  ) {
    this.available = !!(keys.secretKey && keys.publishableKey);
    this.stripe = new Stripe(keys.secretKey || 'not-configured', {
      timeout: 20_000,
    });
  }

  async createIntent(
    input: ChargeInput & { saveCard: boolean },
  ): Promise<IntentResult> {
    const customer = input.saveCard
      ? (await this.stripe.customers.create({ email: input.email })).id
      : undefined;
    const pi = await this.stripe.paymentIntents.create(
      {
        amount: toStripeAmount(input.amountCents, input.currency),
        currency: input.currency.toLowerCase(),
        allowed_payment_method_types: ['card'],
        metadata: { paymentId: input.paymentId },
        ...(customer
          ? { customer, setup_future_usage: 'off_session' as const }
          : {}),
      },
      { idempotencyKey: `intent-${input.paymentId}` },
    );
    return {
      gatewayTxId: pi.id,
      clientSecret: pi.client_secret ?? '',
      publicKey: this.keys.publishableKey,
    };
  }

  async chargeSavedCard(
    input: ChargeInput & { savedCard: SavedCard },
  ): Promise<GatewayPayment> {
    try {
      const pi = await this.stripe.paymentIntents.create(
        {
          amount: toStripeAmount(input.amountCents, input.currency),
          currency: input.currency.toLowerCase(),
          customer: input.savedCard.customer,
          payment_method: input.savedCard.card,
          allowed_payment_method_types: ['card'],
          off_session: true,
          confirm: true,
          metadata: { paymentId: input.paymentId },
        },
        { idempotencyKey: `charge-${input.paymentId}` },
      );
      return this.normalize(pi);
    } catch (err) {
      // A decline (or a bank asking for the cardholder) is a definite "no".
      // Anything else has an unknown outcome and is left to the webhook.
      if (err instanceof Stripe.errors.StripeCardError) {
        return {
          state: 'failed',
          gatewayTxId: err.payment_intent?.id ?? '',
          paymentId: input.paymentId,
          amountCents: input.amountCents,
          currency: input.currency,
          livemode: false,
          failureReason: err.message,
        };
      }
      throw err;
    }
  }

  async fetchPayment(id: string): Promise<GatewayPayment> {
    return this.normalize(await this.stripe.paymentIntents.retrieve(id));
  }

  parseWebhook(rawBody: Buffer, signature: string): GatewayPayment | null {
    if (!this.keys.webhookSecret) throw new Error('No Stripe webhook secret');
    const event = this.stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.keys.webhookSecret,
    );
    switch (event.type) {
      case 'payment_intent.succeeded':
        return this.normalize(event.data.object);
      case 'payment_intent.payment_failed':
      case 'payment_intent.canceled':
        return { ...this.normalize(event.data.object), state: 'failed' };
      case 'charge.refunded': {
        const c = event.data.object;
        const currency = c.currency.toUpperCase();
        return {
          state: 'refunded',
          gatewayTxId: idOf(c.payment_intent) ?? '',
          amountCents: fromStripeAmount(c.amount_refunded, currency),
          currency,
          livemode: c.livemode,
        };
      }
      default:
        return null;
    }
  }

  private normalize(pi: Stripe.PaymentIntent): GatewayPayment {
    const customer = idOf(pi.customer);
    const card = idOf(pi.payment_method);
    const currency = pi.currency.toUpperCase();
    return {
      state:
        pi.status === 'succeeded'
          ? 'succeeded'
          : pi.status === 'canceled'
            ? 'failed'
            : 'pending',
      gatewayTxId: pi.id,
      paymentId: pi.metadata?.paymentId,
      amountCents: fromStripeAmount(pi.amount, currency),
      currency,
      livemode: pi.livemode,
      savedCard: customer && card ? { customer, card } : undefined,
      failureReason: pi.last_payment_error?.message,
    };
  }
}
