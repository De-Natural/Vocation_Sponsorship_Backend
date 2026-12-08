/**
 * Payment gateways:
 *   PAYSTACK → naira cards and Nigerian bank channels
 *   STRIPE   → cards from abroad, in (almost) any currency
 *
 * Monthly gifts save the card on the first charge; our own daily job then
 * charges that saved card, so pausing or cancelling needs no gateway call.
 */
import type { Gateway } from '../../generated/prisma/client.js';

/** A card the gateway keeps for us. We never see card numbers. */
export interface SavedCard {
  customer: string;
  card: string;
}

export interface ChargeInput {
  /** Amount in `currency`, as units x 100 (also for currencies without cents). */
  amountCents: number;
  currency: string;
  paymentId: string;
  email: string;
}

export interface IntentResult {
  gatewayTxId: string;
  /** Stripe client secret / Paystack access code for the browser. */
  clientSecret: string;
  /** Stripe publishable key (safe to expose). */
  publicKey?: string;
}

/** What the gateway says about one payment, after verification. */
export interface GatewayPayment {
  state: 'succeeded' | 'failed' | 'pending' | 'refunded';
  gatewayTxId: string;
  paymentId?: string;
  amountCents: number;
  currency: string;
  /** True only when real money moved. */
  livemode: boolean;
  savedCard?: SavedCard;
  failureReason?: string;
}

export interface PaymentGateway {
  readonly name: Gateway;
  /** False when this gateway has no keys yet. */
  readonly available: boolean;
  readonly simulated: boolean;
  createIntent(
    input: ChargeInput & { saveCard: boolean },
  ): Promise<IntentResult>;
  /** Charge a saved card with no one present (monthly gifts). */
  chargeSavedCard(
    input: ChargeInput & { savedCard: SavedCard },
  ): Promise<GatewayPayment>;
  /** Ask the gateway directly how a payment went. */
  fetchPayment(gatewayTxId: string): Promise<GatewayPayment>;
  /** Verify the signature (throws if wrong). Null = an event we don't use. */
  parseWebhook(rawBody: Buffer, signature: string): GatewayPayment | null;
}

export const STRIPE_GATEWAY = 'STRIPE_GATEWAY';
export const PAYSTACK_GATEWAY = 'PAYSTACK_GATEWAY';
