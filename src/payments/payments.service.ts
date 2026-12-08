import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'crypto';
import type {
  Bill,
  Gateway,
  Payment,
  Prisma,
  Sponsorship,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { AggregationService } from '../aggregation/aggregation.service.js';
import { NotificationsService } from '../notifications/notifications.module.js';
import { SettingsService } from '../settings/settings.service.js';
import { FxRatesService } from '../settings/fx-rates.service.js';
import { AppException } from '../common/http/app-exception.js';
import type { AuthUser } from '../common/auth/jwt-payload.js';
import { isStaff } from '../common/auth/staff.js';
import { addMonth, formatNaira } from '../common/utils/money.js';
import {
  centsToUnits,
  paymentStatusToApi,
  resolveDonorName,
  unitsToCents,
} from '../common/serializers/index.js';
import {
  PAYSTACK_GATEWAY,
  STRIPE_GATEWAY,
  type GatewayPayment,
  type PaymentGateway,
} from '../providers/payments/gateway.interface.js';
import { StubGateway } from '../providers/payments/stub-gateway.provider.js';
import {
  STRIPE_CURRENCIES,
  wholeUnitsOnly,
} from '../providers/payments/currencies.js';
import type {
  ConfirmInputDto,
  CreateIntentInputDto,
  GuestConfirmInputDto,
  GuestIntentInputDto,
  RecurringInputDto,
} from './payments.dto.js';

/** A declined monthly charge is tried again after this long, then paused. */
const RETRY_DAYS = 3;
const MAX_FAILED_ATTEMPTS = 3;

function secretMatches(stored: string | null, given: string): boolean {
  if (!stored) return false;
  const a = Buffer.from(stored);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface GiftMoney {
  chargeCents: number;
  currency: string;
  fxRate: number;
  amountCents: number;
  feePercent: number;
  feeCents: number;
  netAmountCents: number;
}

/**
 * Gifts. The donor pays in any currency; the platform records naira.
 *
 * Money is credited in exactly one place, {@link apply}, and only from what
 * the gateway itself says (a signed webhook, or our own server-to-server
 * check). It runs under a per-student database lock and claims the payment
 * row first, so a repeated or simultaneous notice can never count twice.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aggregation: AggregationService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly fx: FxRatesService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: PaymentGateway,
    @Inject(PAYSTACK_GATEWAY) private readonly paystack: PaymentGateway,
  ) {}

  private gatewayFor(gateway: Gateway): PaymentGateway {
    return gateway === 'STRIPE' ? this.stripe : this.paystack;
  }

  // ═══════════════════ Checkout options ═══════════════════

  /** GET /api/payments/options: ways to pay, and today's online rates. */
  async options() {
    const live = await this.fx.refreshIfStale();
    const rates: Record<string, number> = { NGN: 1 };
    for (const [code, rate] of Object.entries(live?.rates ?? {})) {
      if (STRIPE_CURRENCIES.has(code)) rates[code] = rate;
    }
    return {
      paystack: this.paystack.available,
      stripe: this.stripe.available,
      simulated: this.paystack.simulated || this.stripe.simulated,
      rates,
      wholeUnitCurrencies: Object.keys(rates).filter(wholeUnitsOnly),
      ratesUpdatedAt: live?.updatedAt ?? null,
      ratesSource: live?.source ?? null,
    };
  }

  // ═══════════════════ Starting a gift ═══════════════════

  /** Convert what the donor pays into naira, with the platform fee. */
  private async price(
    amount: number,
    currency: string,
    gateway: Gateway,
  ): Promise<GiftMoney> {
    if (gateway === 'PAYSTACK' && currency !== 'NGN') {
      throw AppException.unprocessable(
        'Paystack gifts are in naira. Choose an international card to pay in another currency.',
        'CURRENCY_NOT_SUPPORTED',
      );
    }
    if (!STRIPE_CURRENCIES.has(currency)) {
      throw AppException.unprocessable(
        'This currency is not supported yet. Please choose another one.',
        'CURRENCY_NOT_SUPPORTED',
      );
    }
    if (wholeUnitsOnly(currency) && !Number.isInteger(amount)) {
      throw AppException.unprocessable(
        `${currency} amounts must be whole numbers.`,
        'WHOLE_AMOUNT_REQUIRED',
      );
    }
    const fxRate = await this.fx.nairaRate(currency);
    if (!fxRate) {
      throw AppException.serviceUnavailable(
        `The exchange rate for ${currency} is not available right now. Please try again shortly or pay in naira.`,
        'RATE_UNAVAILABLE',
      );
    }
    const { minGiftCents, platformFeePercent } = await this.settings.effective();
    const chargeCents = unitsToCents(amount);
    const amountCents = Math.round(chargeCents * fxRate);
    if (amountCents < minGiftCents) {
      throw AppException.unprocessable(
        `The minimum gift is ${formatNaira(minGiftCents)}.`,
        'GIFT_BELOW_MINIMUM',
      );
    }
    const fee = this.settings.computeFee(amountCents, platformFeePercent);
    return {
      chargeCents,
      currency,
      fxRate,
      amountCents,
      feePercent: platformFeePercent,
      feeCents: fee.feeCents,
      netAmountCents: fee.netCents,
    };
  }

  private async ownSponsor(userId: string) {
    const sponsor = await this.prisma.sponsorProfile.findUnique({
      where: { userId },
      include: { user: { select: { email: true } } },
    });
    if (!sponsor) {
      throw AppException.notFound(
        'No sponsor profile for this account',
        'SPONSOR_PROFILE_NOT_FOUND',
      );
    }
    return sponsor;
  }

  private async fundableBill(billId: string) {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      include: { religious: { include: { user: true } } },
    });
    if (!bill) throw AppException.notFound('Bill not found', 'BILL_NOT_FOUND');
    if (bill.status === 'ARCHIVED') {
      throw AppException.unprocessable(
        'This bill is no longer accepting contributions',
        'BILL_NOT_AVAILABLE',
      );
    }
    if (
      bill.religious.verificationState !== 'VERIFIED' ||
      bill.religious.user.isSuspended
    ) {
      throw AppException.unprocessable(
        'This student is not currently accepting contributions',
        'STUDENT_NOT_AVAILABLE',
      );
    }
    return bill;
  }

  async createIntent(userId: string, dto: CreateIntentInputDto) {
    const sponsor = await this.ownSponsor(userId);
    return this.openGift(dto, sponsor.user.email, {
      sponsorId: sponsor.id,
      isAnonymous: dto.anonymous ?? sponsor.anonymousByDefault,
    });
  }

  async createGuestIntent(dto: GuestIntentInputDto) {
    return this.openGift(dto, dto.email, {
      guestName: dto.name,
      guestEmail: dto.email,
      isAnonymous: dto.anonymous ?? false,
    });
  }

  /** The first charge also saves the card; later months use {@link chargeDueRecurring}. */
  async createRecurring(userId: string, dto: RecurringInputDto) {
    const sponsor = await this.ownSponsor(userId);
    return this.openGift(
      dto,
      sponsor.user.email,
      {
        sponsorId: sponsor.id,
        isAnonymous: dto.anonymous ?? sponsor.anonymousByDefault,
      },
      true,
    );
  }

  private async openGift(
    dto: CreateIntentInputDto,
    email: string,
    donor: {
      sponsorId?: string;
      guestName?: string;
      guestEmail?: string;
      isAnonymous: boolean;
    },
    monthly = false,
  ) {
    const bill = await this.fundableBill(dto.billId);
    const gateway: Gateway = dto.method === 'card' ? 'STRIPE' : 'PAYSTACK';
    const gw = this.gatewayFor(gateway);
    if (!gw.available) {
      throw AppException.serviceUnavailable(
        'This way of paying is not available yet. Please choose another one.',
        'GATEWAY_UNAVAILABLE',
      );
    }
    const money = await this.price(dto.amount, dto.currency, gateway);

    const payment = await this.prisma.$transaction(async (tx) => {
      const sponsorship =
        monthly && donor.sponsorId
          ? await tx.sponsorship.create({
              data: {
                sponsorId: donor.sponsorId,
                religiousId: bill.religiousId,
                billId: bill.id,
                chargeCents: money.chargeCents,
                currency: money.currency,
                amountCents: money.amountCents,
                status: 'PENDING', // becomes ACTIVE when the first charge succeeds
                gateway,
                nextChargeDate: addMonth(new Date()),
                isAnonymous: donor.isAnonymous,
              },
            })
          : null;
      return this.createPayment(tx, {
        ...donor,
        ...money,
        religiousId: bill.religiousId,
        billId: bill.id,
        gateway,
        sponsorshipId: sponsorship?.id,
      });
    });

    let intent;
    try {
      intent = await gw.createIntent({
        amountCents: money.chargeCents,
        currency: money.currency,
        paymentId: payment.id,
        email,
        saveCard: monthly,
      });
    } catch (err) {
      const message = (err as Error).message;
      this.logger.error(`${gateway} could not start ${payment.id}: ${message}`);
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureReason: 'Checkout could not be started' },
      });
      throw AppException.serviceUnavailable(
        'We could not start the payment. Please try again, or choose another currency or way of paying.',
        'CHECKOUT_FAILED',
      );
    }
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { gatewayTxId: intent.gatewayTxId, gatewayRef: intent.clientSecret },
    });

    return {
      paymentId: payment.id,
      sponsorshipId: payment.sponsorshipId ?? undefined,
      gateway,
      clientSecret: intent.clientSecret,
      publicKey: intent.publicKey,
      simulated: gw.simulated,
      /** The gift in naira, and what the card is actually charged. */
      amount: centsToUnits(money.amountCents),
      chargeAmount: centsToUnits(money.chargeCents),
      chargeCurrency: money.currency,
    };
  }

  private createPayment(
    tx: Prisma.TransactionClient,
    input: GiftMoney & {
      religiousId: string;
      billId: string;
      gateway: Gateway;
      isAnonymous: boolean;
      sponsorId?: string;
      guestName?: string;
      guestEmail?: string;
      sponsorshipId?: string;
    },
  ): Promise<Payment> {
    const { billId, ...data } = input;
    return tx.payment.create({
      data: {
        ...data,
        status: 'PENDING',
        // Unique placeholder until the gateway returns its own id.
        gatewayTxId: `pending_${randomUUID()}`,
        isRecurring: !!data.sponsorshipId,
        splits: {
          create: [
            {
              billId,
              amountCents: data.amountCents,
              netAmountCents: data.netAmountCents,
            },
          ],
        },
      },
    });
  }

  // ═══════════════════ Confirming ═══════════════════

  /** The browser says checkout finished; we ask the gateway ourselves. */
  async confirm(userId: string, dto: ConfirmInputDto) {
    const sponsor = await this.ownSponsor(userId);
    const payment = await this.prisma.payment.findUnique({
      where: { id: dto.paymentId },
    });
    if (!payment || payment.sponsorId !== sponsor.id) {
      throw AppException.notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    }
    return this.checkWithGateway(payment, dto.simulate);
  }

  async confirmGuest(dto: GuestConfirmInputDto) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: dto.paymentId },
    });
    if (
      !payment ||
      payment.sponsorId !== null ||
      // The secret is kept after confirmation so a repeat check still works.
      !secretMatches(payment.gatewayRef, dto.clientSecret)
    ) {
      throw AppException.notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    }
    return this.checkWithGateway(payment, dto.simulate);
  }

  private async checkWithGateway(
    payment: Payment,
    simulate?: 'success' | 'decline',
  ) {
    if (payment.status === 'PENDING' || payment.status === 'FAILED') {
      const gw = this.gatewayFor(payment.gateway);
      const simulatedPayment = payment.gatewayTxId.startsWith('sim_');
      if (gw instanceof StubGateway) {
        if (simulate && simulatedPayment) {
          await this.apply(
            payment.gateway,
            gw.outcome(
              {
                paymentId: payment.id,
                amountCents: payment.chargeCents,
                currency: payment.currency,
              },
              payment.gatewayTxId,
              simulate,
            ),
          );
        }
      } else if (!simulatedPayment) {
        try {
          await this.apply(
            payment.gateway,
            await gw.fetchPayment(payment.gatewayTxId),
          );
        } catch (err) {
          // The webhook will still settle it.
          this.logger.warn(
            `Could not check ${payment.id}: ${(err as Error).message}`,
          );
        }
      }
    }
    const fresh = await this.prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });
    return {
      paymentId: payment.id,
      status: paymentStatusToApi[fresh.status],
      amount: centsToUnits(fresh.amountCents),
      failureReason: fresh.failureReason ?? undefined,
    };
  }

  async handleWebhook(
    gateway: Gateway,
    rawBody: Buffer,
    signature: string,
  ): Promise<{ received: true }> {
    let event: GatewayPayment | null;
    try {
      event = this.gatewayFor(gateway).parseWebhook(rawBody, signature);
    } catch {
      throw AppException.unauthorized(
        'Invalid webhook signature',
        'INVALID_WEBHOOK_SIGNATURE',
      );
    }
    if (event) await this.apply(gateway, event);
    return { received: true };
  }

  /** The only place a gift's status changes. Safe to call repeatedly. */
  async apply(gateway: Gateway, event: GatewayPayment): Promise<void> {
    if (event.state === 'pending') return;
    const payment =
      (event.paymentId
        ? await this.prisma.payment.findUnique({ where: { id: event.paymentId } })
        : null) ??
      (event.gatewayTxId
        ? await this.prisma.payment.findUnique({
            where: { gatewayTxId: event.gatewayTxId },
          })
        : null);
    if (!payment || payment.gateway !== gateway) {
      this.logger.warn(
        `${gateway} reported an unknown payment ${event.paymentId ?? event.gatewayTxId}`,
      );
      return;
    }
    if (event.state === 'failed') return this.markFailed(payment, event);
    if (event.state === 'refunded') return this.markRefunded(payment, event);

    if (
      event.amountCents !== payment.chargeCents ||
      event.currency !== payment.currency
    ) {
      this.logger.error(
        `Payment ${payment.id} NOT credited: expected ${payment.chargeCents} ${payment.currency}, ` +
          `${gateway} reported ${event.amountCents} ${event.currency}`,
      );
      return;
    }

    // Use the rate at the moment the money arrives; fall back to the one the
    // donor was shown. Read before the transaction: it may touch the network.
    const fxRate =
      (await this.fx.nairaRate(payment.currency)) ?? payment.fxRate;
    const amountCents = Math.round(payment.chargeCents * fxRate);
    const { feeCents, netCents } = this.settings.computeFee(
      amountCents,
      payment.feePercent,
    );

    const credited = await this.prisma.$transaction(async (tx) => {
      await this.aggregation.lockStudent(payment.religiousId, tx);
      const claim = await tx.payment.updateMany({
        where: { id: payment.id, status: { in: ['PENDING', 'FAILED'] } },
        data: {
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          failureReason: null,
          livemode: event.livemode,
          gatewayTxId: event.gatewayTxId,
          fxRate,
          amountCents,
          feeCents,
          netAmountCents: netCents,
        },
      });
      if (claim.count !== 1) return false; // already counted
      // Every gift funds one bill, so its split is the whole gift.
      await tx.paymentSplit.updateMany({
        where: { paymentId: payment.id },
        data: { amountCents, netAmountCents: netCents },
      });
      await this.recompute(payment, tx);
      if (payment.sponsorshipId) {
        await this.onMonthlySuccess(tx, payment.sponsorshipId, event, amountCents);
      }
      return true;
    });
    if (credited) await this.announceConfirmed(payment.id);
  }

  private async recompute(payment: Payment, tx: Prisma.TransactionClient) {
    const splits = await tx.paymentSplit.findMany({
      where: { paymentId: payment.id },
    });
    for (const s of splits) await this.aggregation.recomputeBill(s.billId, tx);
    await this.aggregation.recomputeReligiousAggregates(payment.religiousId, tx);
  }

  private async onMonthlySuccess(
    tx: Prisma.TransactionClient,
    sponsorshipId: string,
    event: GatewayPayment,
    amountCents: number,
  ) {
    const sub = await tx.sponsorship.findUniqueOrThrow({
      where: { id: sponsorshipId },
    });
    const starting = sub.status === 'PENDING';
    await tx.sponsorship.update({
      where: { id: sponsorshipId },
      data: {
        amountCents,
        failedAttempts: 0,
        ...(starting
          ? {
              // Without a reusable card there is nothing to charge next month.
              status: event.savedCard ? 'ACTIVE' : 'CANCELLED',
              gatewayCustomer: event.savedCard?.customer,
              gatewayCard: event.savedCard?.card,
              nextChargeDate: addMonth(new Date()),
            }
          : {}),
      },
    });
  }

  private async markFailed(payment: Payment, event: GatewayPayment) {
    const claim = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'PENDING' },
      data: {
        status: 'FAILED',
        failureReason: event.failureReason ?? 'The payment was declined',
      },
    });
    if (claim.count !== 1 || !payment.sponsorshipId) return;

    const sub = await this.prisma.sponsorship.findUnique({
      where: { id: payment.sponsorshipId },
      include: { sponsor: { include: { user: true } } },
    });
    // A declined first charge is shown on screen; the gift never started.
    if (!sub || sub.status !== 'ACTIVE') return;

    const failedAttempts = sub.failedAttempts + 1;
    const pause = failedAttempts >= MAX_FAILED_ATTEMPTS;
    await this.prisma.sponsorship.update({
      where: { id: sub.id },
      data: {
        failedAttempts,
        ...(pause
          ? { status: 'PAUSED' }
          : { nextChargeDate: new Date(Date.now() + RETRY_DAYS * 86_400_000) }),
      },
    });
    const body = pause
      ? 'We could not charge your card after several tries, so your monthly gift is paused. To continue, cancel it and start a new one with another card.'
      : `We could not charge your card for your monthly gift. We will try again in ${RETRY_DAYS} days.`;
    await this.notifications.notify({
      userId: sub.sponsor.userId,
      type: 'RECURRING_FAILED',
      title: 'Your monthly gift could not be processed',
      body,
    });
    await this.notifications.sendEmail({
      to: sub.sponsor.user.email,
      template: 'recurring-failed',
      subject: 'Your monthly gift could not be processed',
      data: { name: sub.sponsor.fullName, message: body },
    });
  }

  /** Full refunds only; a part refund is left for the admin to handle. */
  private async markRefunded(payment: Payment, event: GatewayPayment) {
    if (event.amountCents < payment.chargeCents) {
      this.logger.warn(`Part refund on ${payment.id}: totals were not changed`);
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await this.aggregation.lockStudent(payment.religiousId, tx);
      const claim = await tx.payment.updateMany({
        where: { id: payment.id, status: 'CONFIRMED' },
        data: { status: 'REFUNDED' },
      });
      if (claim.count === 1) await this.recompute(payment, tx);
    });
  }

  private async announceConfirmed(paymentId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        sponsor: { include: { user: true } },
        religious: { include: { user: true } },
        splits: { include: { bill: true } },
      },
    });
    if (!payment) return;

    const billName = payment.splits.map((s) => s.bill.name).join(', ');
    const naira = formatNaira(payment.amountCents);
    const donor = payment.isAnonymous
      ? 'An anonymous sponsor'
      : (payment.sponsor?.fullName ?? payment.guestName ?? 'A sponsor');

    await this.notifications.notify({
      userId: payment.religious.userId,
      type: 'PAYMENT_RECEIVED',
      title: 'You received a gift!',
      body: `${donor} gave ${naira} toward ${billName}.`,
      meta: { paymentId: payment.id },
    });
    await this.notifications.sendEmail({
      to: payment.religious.user.email,
      template: 'payment-received',
      subject: 'You received a new gift on Vocation Sponsorship',
      data: { name: payment.religious.fullName, donor, amount: naira, billName },
    });

    const receiptTo = payment.sponsor?.user.email ?? payment.guestEmail;
    const { emailReceipts } = await this.settings.effective();
    if (emailReceipts && receiptTo) {
      await this.notifications.sendEmail({
        to: receiptTo,
        template: 'payment-receipt',
        subject: 'Your Vocation Sponsorship gift receipt',
        data: {
          name: payment.sponsor?.fullName ?? payment.guestName,
          guest: !payment.sponsorId,
          amount: naira,
          charged: chargedLabel(payment),
          studentName: payment.religious.fullName,
          billName,
          transactionId: payment.gatewayTxId,
          date: (payment.confirmedAt ?? payment.createdAt).toISOString(),
        },
      });
    }
  }

  // ═══════════════════ Monthly charges (daily job) ═══════════════════

  async chargeDueRecurring(): Promise<{
    due: number;
    charged: number;
    skipped: number;
  }> {
    const due = await this.prisma.sponsorship.findMany({
      where: {
        status: 'ACTIVE',
        gatewayCard: { not: null },
        nextChargeDate: { lte: this.aggregation.now() },
      },
      include: {
        sponsor: { include: { user: true } },
        religious: { include: { user: true } },
        bill: true,
      },
    });
    let charged = 0;
    for (const sub of due) {
      try {
        if (await this.chargeOne(sub)) charged += 1;
      } catch (err) {
        // Unknown outcome (e.g. a timeout): the payment stays PENDING and the
        // webhook settles it. It is never charged again for this month.
        this.logger.error(
          `Monthly charge for ${sub.id}: ${(err as Error).message}`,
        );
      }
    }
    if (due.length) {
      this.logger.log(`Monthly gifts: ${due.length} due, ${charged} charged`);
    }
    return { due: due.length, charged, skipped: due.length - charged };
  }

  private async chargeOne(
    sub: Prisma.SponsorshipGetPayload<{
      include: {
        sponsor: { include: { user: true } };
        religious: { include: { user: true } };
        bill: true;
      };
    }>,
  ): Promise<boolean> {
    const gw = this.gatewayFor(sub.gateway);
    const simulatedCard = sub.gatewayCard === 'sim_card';
    if (!gw.available || gw.simulated !== simulatedCard) return false;

    const bill = await this.billForMonthly(sub, sub.bill);
    const money = bill
      ? await this.price(centsToUnits(sub.chargeCents), sub.currency, sub.gateway)
      : null;

    // Move the date on first, so a second run can never charge twice.
    const payment = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.sponsorship.updateMany({
        where: {
          id: sub.id,
          status: 'ACTIVE',
          nextChargeDate: sub.nextChargeDate,
        },
        data: { nextChargeDate: addMonth(sub.nextChargeDate, new Date()) },
      });
      if (claim.count !== 1 || !bill || !money) return null;
      return this.createPayment(tx, {
        ...money,
        sponsorId: sub.sponsorId,
        religiousId: sub.religiousId,
        billId: bill.id,
        gateway: sub.gateway,
        isAnonymous: sub.isAnonymous,
        sponsorshipId: sub.id,
      });
    });
    if (!payment) return false;

    const result = await gw.chargeSavedCard({
      amountCents: payment.chargeCents,
      currency: payment.currency,
      paymentId: payment.id,
      email: sub.sponsor.user.email,
      savedCard: { customer: sub.gatewayCustomer!, card: sub.gatewayCard! },
    });
    await this.apply(sub.gateway, result);
    return result.state === 'succeeded';
  }

  /**
   * The bill this month's charge goes to: the chosen one, or the student's
   * next due bill once that is funded. Null = nothing to fund, so the sponsor
   * is not charged this month.
   */
  private async billForMonthly(
    sub: Sponsorship & {
      religious: { verificationState: string; user: { isSuspended: boolean } };
    },
    chosen: Bill,
  ): Promise<Bill | null> {
    if (
      sub.religious.verificationState !== 'VERIFIED' ||
      sub.religious.user.isSuspended
    ) {
      return null;
    }
    if (chosen.status === 'ACTIVE' || chosen.status === 'OVERDUE') return chosen;
    return this.prisma.bill.findFirst({
      where: {
        religiousId: sub.religiousId,
        status: { in: ['ACTIVE', 'OVERDUE'] },
      },
      orderBy: { dueDate: 'asc' },
    });
  }

  // ═══════════════════ Receipt ═══════════════════

  /** The sponsor who paid, or staff. */
  async receipt(user: AuthUser, paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        sponsor: { include: { user: true } },
        religious: true,
        splits: { include: { bill: true } },
      },
    });
    if (!payment) {
      throw AppException.notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    }
    const isAdmin = isStaff(user.role);
    const isOwner = payment.sponsor?.userId === user.userId;
    if (!isAdmin && !isOwner) {
      throw AppException.forbidden(
        'You cannot view this receipt',
        'NOT_RECEIPT_OWNER',
      );
    }
    return {
      id: payment.id,
      transactionId: payment.gatewayTxId,
      date: (payment.confirmedAt ?? payment.createdAt).toISOString(),
      status: paymentStatusToApi[payment.status],
      amount: centsToUnits(payment.amountCents),
      charged: chargedLabel(payment),
      recurring: payment.isRecurring,
      donorName: resolveDonorName(
        payment.isAnonymous,
        payment.sponsor?.fullName ?? payment.guestName,
        true,
      ),
      anonymous: payment.isAnonymous,
      studentName: payment.religious.fullName,
      congregation: payment.religious.congregationName,
      items: payment.splits.map((s) => ({
        billName: s.bill.name,
        amount: centsToUnits(s.amountCents),
      })),
      organizationName: (await this.settings.effective()).organizationName,
    };
  }
}

/** "USD 50.00" for the donor's own receipt; undefined when they paid naira. */
function chargedLabel(p: Payment): string | undefined {
  return p.currency === 'NGN'
    ? undefined
    : `${p.currency} ${centsToUnits(p.chargeCents).toFixed(2)}`;
}
