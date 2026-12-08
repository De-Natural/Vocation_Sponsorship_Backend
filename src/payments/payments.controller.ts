import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { PaymentsService } from './payments.service.js';
import { WithdrawalsService } from '../withdrawals/withdrawals.service.js';
import { ok } from '../common/http/response.js';
import { Public, Roles, CurrentUser, RateLimit } from '../common/index.js';
import { type AuthUser } from '../common/auth/jwt-payload.js';
import { AppException } from '../common/http/app-exception.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  createIntentSchema,
  type CreateIntentInputDto,
  confirmSchema,
  type ConfirmInputDto,
  recurringSchema,
  type RecurringInputDto,
  guestIntentSchema,
  type GuestIntentInputDto,
  guestConfirmSchema,
  type GuestConfirmInputDto,
} from './payments.dto.js';

/** Express request that carries the raw body (NestFactory rawBody:true). */
type RawBodyRequest = Request & { rawBody?: Buffer };

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  // GET /api/payments/options — ways to pay and today's exchange rates
  @Public()
  @Get('options')
  async options() {
    return ok(await this.payments.options());
  }

  // POST /api/payments/intent — start a one-time gift (sponsor only)
  @Roles('SPONSOR')
  @RateLimit({ limit: 30, windowSeconds: 3600, by: 'user', name: 'payment-intent' })
  @Post('intent')
  async createIntent(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createIntentSchema)) dto: CreateIntentInputDto,
  ) {
    const res = await this.payments.createIntent(user.userId, dto);
    return ok(res, 'Payment initiated — complete it with your card');
  }

  // POST /api/payments/confirm — finalise a collected gift (sponsor only)
  @Roles('SPONSOR')
  @Post('confirm')
  async confirm(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(confirmSchema)) dto: ConfirmInputDto,
  ) {
    const res = await this.payments.confirm(user.userId, dto);
    return ok(res);
  }

  // ─────────────── Guest checkout (public, IP rate-limited) ───────────────

  // POST /api/payments/guest/intent — one-time gift without an account
  @Public()
  @RateLimit({ limit: 10, windowSeconds: 3600, by: 'ip', name: 'guest-payment-intent' })
  @Post('guest/intent')
  async createGuestIntent(
    @Body(new ZodValidationPipe(guestIntentSchema)) dto: GuestIntentInputDto,
  ) {
    const res = await this.payments.createGuestIntent(dto);
    return ok(res, 'Payment initiated — complete it with your card');
  }

  // POST /api/payments/guest/confirm — finalise a guest gift (needs its clientSecret)
  @Public()
  @RateLimit({ limit: 20, windowSeconds: 3600, by: 'ip', name: 'guest-payment-confirm' })
  @Post('guest/confirm')
  async confirmGuest(
    @Body(new ZodValidationPipe(guestConfirmSchema)) dto: GuestConfirmInputDto,
  ) {
    const res = await this.payments.confirmGuest(dto);
    return ok(res);
  }

  // POST /api/payments/recurring — start a monthly sponsorship (sponsor only)
  @Roles('SPONSOR')
  @RateLimit({ limit: 20, windowSeconds: 3600, by: 'user', name: 'payment-recurring' })
  @Post('recurring')
  async recurring(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(recurringSchema)) dto: RecurringInputDto,
  ) {
    const res = await this.payments.createRecurring(user.userId, dto);
    return ok(res, 'Complete the first payment to start your monthly gift');
  }

  // GET /api/payments/:id/receipt — sponsor (owner) or admin
  @Get(':id/receipt')
  async receipt(@CurrentUser() user: AuthUser, @Param('id') paymentId: string) {
    const res = await this.payments.receipt(user, paymentId);
    return ok(res);
  }

  // ─────────────────── Webhooks (public, signature-verified) ───────────────────

  // POST /api/payments/webhooks/stripe
  @Public()
  @Post('webhooks/stripe')
  async stripeWebhook(
    @Req() req: RawBodyRequest,
    @Headers('stripe-signature') signature?: string,
  ) {
    const raw = this.requireRawBody(req);
    const res = await this.payments.handleWebhook('STRIPE', raw, signature ?? '');
    return res;
  }

  // POST /api/payments/webhooks/paystack
  @Public()
  @Post('webhooks/paystack')
  async paystackWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-paystack-signature') signature?: string,
  ) {
    const raw = this.requireRawBody(req);
    // A Paystack account has one webhook address: transfers come here too.
    const event = this.eventName(raw);
    if (event.startsWith('transfer.')) {
      return this.withdrawals.handlePaystackWebhook(raw, signature);
    }
    return this.payments.handleWebhook('PAYSTACK', raw, signature ?? '');
  }

  /** Only used to choose the handler; each handler checks the signature. */
  private eventName(raw: Buffer): string {
    try {
      return String((JSON.parse(raw.toString('utf8')) as { event?: unknown }).event ?? '');
    } catch {
      return '';
    }
  }

  /** The raw request body is required to verify a gateway signature (PRD §5.2). */
  private requireRawBody(req: RawBodyRequest): Buffer {
    if (!req.rawBody || req.rawBody.length === 0) {
      throw AppException.badRequest(
        'Missing raw request body for webhook verification',
        'MISSING_RAW_BODY',
      );
    }
    return req.rawBody;
  }
}
