import { createHmac } from 'crypto';
import Stripe from 'stripe';
import { addMonth } from '../../common/utils/money.js';
import { sniffMimeType } from '../../uploads/uploads.service.js';
import { fromStripeAmount, toStripeAmount } from './currencies.js';
import { PaystackGateway } from './paystack-gateway.provider.js';
import { StripeGateway } from './stripe-gateway.provider.js';

describe('Paystack webhooks', () => {
  const gateway = new PaystackGateway('sk_test_x');
  const body = Buffer.from(
    JSON.stringify({
      event: 'charge.success',
      data: {
        status: 'success',
        reference: 'vm-gift-1',
        amount: 500000,
        currency: 'NGN',
        domain: 'test',
        metadata: { paymentId: '1' },
        customer: { email: 'a@example.com' },
        authorization: { authorization_code: 'AUTH_1', reusable: true },
      },
    }),
  );
  const sign = (key: string, b = body) =>
    createHmac('sha512', key).update(b).digest('hex');

  it('reads a signed event', () => {
    expect(gateway.parseWebhook(body, sign('sk_test_x'))).toMatchObject({
      state: 'succeeded',
      paymentId: '1',
      amountCents: 500000,
      livemode: false,
      savedCard: { customer: 'a@example.com', card: 'AUTH_1' },
    });
  });

  it('refuses a forged, missing or empty-key signature', () => {
    expect(() => gateway.parseWebhook(body, sign('other'))).toThrow();
    expect(() => gateway.parseWebhook(body, '')).toThrow();
    expect(() => new PaystackGateway('').parseWebhook(body, sign(''))).toThrow();
  });
});

describe('Stripe webhooks', () => {
  const gateway = new StripeGateway({
    secretKey: 'sk_test_x',
    publishableKey: 'pk_test_x',
    webhookSecret: 'whsec_x',
  });
  const payload = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_1',
        status: 'succeeded',
        amount: 5000,
        currency: 'jpy',
        livemode: true,
        metadata: { paymentId: '9' },
      },
    },
  });

  it('reads a signed event and undoes the zero-decimal amount', () => {
    const header = new Stripe('x').webhooks.generateTestHeaderString({
      payload,
      secret: 'whsec_x',
    });
    expect(gateway.parseWebhook(Buffer.from(payload), header)).toMatchObject({
      state: 'succeeded',
      paymentId: '9',
      amountCents: 500000,
      currency: 'JPY',
      livemode: true,
    });
  });

  it('refuses a forged signature', () => {
    expect(() => gateway.parseWebhook(Buffer.from(payload), 't=1,v1=abc')).toThrow();
  });
});

it('converts Stripe amounts both ways', () => {
  for (const [code, stripe] of [['USD', 1200], ['JPY', 12], ['KWD', 12000]] as const) {
    expect(toStripeAmount(1200, code)).toBe(stripe);
    expect(fromStripeAmount(stripe, code)).toBe(1200);
  }
});

it('adds months without skipping short ones', () => {
  const jan31 = new Date('2027-01-31T10:00:00Z');
  expect(addMonth(jan31).toISOString()).toBe('2027-02-28T10:00:00.000Z');
  expect(addMonth(jan31, new Date('2027-04-01T00:00:00Z')).toISOString()).toBe(
    '2027-04-30T10:00:00.000Z',
  );
});

it('recognises files by their content', () => {
  const pad = Buffer.alloc(12);
  expect(sniffMimeType(Buffer.concat([Buffer.from('%PDF-1.7'), pad]))).toBe('application/pdf');
  expect(sniffMimeType(Buffer.concat([Buffer.from('<svg onload=x>'), pad]))).toBeNull();
});
