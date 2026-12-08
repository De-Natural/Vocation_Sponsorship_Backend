import { createHmac, timingSafeEqual } from 'crypto';
import type {
  ChargeInput,
  GatewayPayment,
  IntentResult,
  PaymentGateway,
  SavedCard,
} from './gateway.interface.js';

interface PaystackTx {
  status: string;
  reference: string;
  amount: number;
  currency: string;
  domain: string;
  gateway_response?: string;
  metadata?: { paymentId?: string } | string | null;
  customer?: { email?: string };
  authorization?: { authorization_code?: string; reusable?: boolean };
}

/** Paystack answered "no" (as opposed to a timeout, whose outcome is unknown). */
class PaystackRefused extends Error {}

/** Constant-time check of Paystack's x-paystack-signature header. */
export function paystackSignatureValid(
  secretKey: string,
  rawBody: Buffer,
  signature: string | undefined,
): boolean {
  if (!secretKey || !signature) return false;
  const a = Buffer.from(
    createHmac('sha512', secretKey).update(rawBody).digest('hex'),
  );
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Paystack: gifts paid directly in naira. Amounts are kobo. */
export class PaystackGateway implements PaymentGateway {
  readonly name = 'PAYSTACK' as const;
  readonly simulated = false;
  readonly available: boolean;

  constructor(private readonly secretKey: string) {
    this.available = !!secretKey;
  }

  /** Our reference, also used as the transaction id. */
  private ref = (paymentId: string) => `vm-gift-${paymentId}`;

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`https://api.paystack.co${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: T;
    };
    if (res.ok && json.status && json.data) return json.data;
    const message = json.message || `Paystack request failed (${res.status})`;
    if (res.status >= 400 && res.status < 500) throw new PaystackRefused(message);
    throw new Error(message);
  }

  async createIntent(
    input: ChargeInput & { saveCard: boolean },
  ): Promise<IntentResult> {
    const reference = this.ref(input.paymentId);
    const data = await this.call<{ access_code: string }>(
      '/transaction/initialize',
      {
        email: input.email,
        amount: input.amountCents,
        currency: 'NGN',
        reference,
        metadata: { paymentId: input.paymentId },
        // Only a card can be charged again next month.
        ...(input.saveCard ? { channels: ['card'] } : {}),
      },
    );
    return { gatewayTxId: reference, clientSecret: data.access_code };
  }

  async chargeSavedCard(
    input: ChargeInput & { savedCard: SavedCard },
  ): Promise<GatewayPayment> {
    const reference = this.ref(input.paymentId);
    try {
      const tx = await this.call<PaystackTx>(
        '/transaction/charge_authorization',
        {
          email: input.savedCard.customer,
          authorization_code: input.savedCard.card,
          amount: input.amountCents,
          currency: 'NGN',
          reference, // unique: Paystack refuses to charge it twice
          metadata: { paymentId: input.paymentId },
        },
      );
      return { ...this.normalize(tx), paymentId: input.paymentId };
    } catch (err) {
      if (!(err instanceof PaystackRefused)) throw err;
      return {
        state: 'failed',
        gatewayTxId: reference,
        paymentId: input.paymentId,
        amountCents: input.amountCents,
        currency: 'NGN',
        livemode: false,
        failureReason: err.message,
      };
    }
  }

  async fetchPayment(reference: string): Promise<GatewayPayment> {
    return this.normalize(
      await this.call<PaystackTx>(
        `/transaction/verify/${encodeURIComponent(reference)}`,
      ),
    );
  }

  parseWebhook(rawBody: Buffer, signature: string): GatewayPayment | null {
    if (!paystackSignatureValid(this.secretKey, rawBody, signature)) {
      throw new Error('Invalid Paystack signature');
    }
    const event = JSON.parse(rawBody.toString('utf8')) as {
      event: string;
      data: PaystackTx & { transaction_reference?: string };
    };
    if (event.event === 'charge.success') return this.normalize(event.data);
    if (event.event === 'refund.processed') {
      return {
        state: 'refunded',
        gatewayTxId: event.data.transaction_reference ?? '',
        amountCents: Number(event.data.amount),
        currency: event.data.currency,
        livemode: event.data.domain === 'live',
      };
    }
    return null;
  }

  private normalize(tx: PaystackTx): GatewayPayment {
    const auth = tx.authorization;
    const email = tx.customer?.email;
    return {
      state:
        tx.status === 'success'
          ? 'succeeded'
          : tx.status === 'failed'
            ? 'failed'
            : tx.status === 'reversed'
              ? 'refunded'
              : 'pending',
      gatewayTxId: tx.reference,
      paymentId:
        tx.metadata && typeof tx.metadata === 'object'
          ? tx.metadata.paymentId
          : undefined,
      amountCents: Number(tx.amount),
      currency: tx.currency,
      livemode: tx.domain === 'live',
      savedCard:
        auth?.reusable && auth.authorization_code && email
          ? { customer: email, card: auth.authorization_code }
          : undefined,
      failureReason: tx.gateway_response,
    };
  }
}
