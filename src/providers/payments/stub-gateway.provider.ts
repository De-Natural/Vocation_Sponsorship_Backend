import { randomUUID } from 'crypto';
import type { Gateway } from '../../generated/prisma/client.js';
import type {
  ChargeInput,
  GatewayPayment,
  IntentResult,
  PaymentGateway,
} from './gateway.interface.js';

/**
 * Simulated gateway for local development. It accepts no webhooks at all, so
 * nothing from outside can mark a gift as paid, and its gifts are never
 * `livemode`, so they can never be withdrawn as real money.
 */
export class StubGateway implements PaymentGateway {
  readonly simulated = true;

  constructor(
    public readonly name: Gateway,
    /** False hides this way of paying, as on the real site without keys. */
    public readonly available = true,
  ) {}

  async createIntent(): Promise<IntentResult> {
    const id = `sim_${randomUUID()}`;
    return { gatewayTxId: id, clientSecret: `${id}_secret_${randomUUID()}` };
  }

  async chargeSavedCard(input: ChargeInput): Promise<GatewayPayment> {
    return this.outcome(input, `sim_${randomUUID()}`, 'success');
  }

  async fetchPayment(): Promise<GatewayPayment> {
    throw new Error('Simulated payments have nothing to fetch');
  }

  parseWebhook(): GatewayPayment | null {
    throw new Error('Simulated gateways do not accept webhooks');
  }

  /** The result of the test card chosen on the simulated checkout. */
  outcome(
    input: Pick<ChargeInput, 'paymentId' | 'amountCents' | 'currency'>,
    gatewayTxId: string,
    result: 'success' | 'decline',
  ): GatewayPayment {
    const ok = result === 'success';
    return {
      state: ok ? 'succeeded' : 'failed',
      gatewayTxId,
      paymentId: input.paymentId,
      amountCents: input.amountCents,
      currency: input.currency,
      livemode: false,
      savedCard: ok ? { customer: 'sim_customer', card: 'sim_card' } : undefined,
      failureReason: ok ? undefined : 'The test card was declined',
    };
  }
}
