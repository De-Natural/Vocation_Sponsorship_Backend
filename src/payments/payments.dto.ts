import { z } from 'zod';

/**
 * Card data NEVER reaches this API: the browser gives it straight to Paystack
 * or Stripe using the returned client secret.
 */

// Accept "50", 50 or "50.00".
const money = z
  .union([z.string(), z.number()])
  .transform((v) => Number(v))
  .refine((n) => Number.isFinite(n) && n > 0, {
    message: 'Amount must be greater than 0',
  })
  .refine((n) => n <= 100_000_000, { message: 'This amount is too large' });

const gift = {
  billId: z.string().min(1, 'A bill must be selected'),
  /** In `currency`. */
  amount: money,
  /** The donor's own currency (Stripe). Paystack gifts are always naira. */
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Choose a currency')
    .default('NGN'),
  anonymous: z.boolean().optional(),
  method: z.enum(['card', 'paystack']).default('paystack'), // card = Stripe
};

export const createIntentSchema = z.object(gift);
export type CreateIntentInputDto = z.infer<typeof createIntentSchema>;

export const recurringSchema = z.object(gift);
export type RecurringInputDto = z.infer<typeof recurringSchema>;

// Giving without an account: a name and an email for the receipt.
export const guestIntentSchema = z.object({
  ...gift,
  name: z.string().trim().min(2, 'Please enter your name').max(120, 'Name is too long'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .email('Please enter a valid email address'),
});
export type GuestIntentInputDto = z.infer<typeof guestIntentSchema>;

// After checkout the browser calls this; the server asks the gateway itself.
export const confirmSchema = z.object({
  paymentId: z.string().min(1),
  /** Simulated checkout only: which test card was used. Ignored otherwise. */
  simulate: z.enum(['success', 'decline']).optional(),
});
export type ConfirmInputDto = z.infer<typeof confirmSchema>;

// A guest has no session: the client secret proves they started the payment.
export const guestConfirmSchema = confirmSchema.extend({
  clientSecret: z.string().min(1),
});
export type GuestConfirmInputDto = z.infer<typeof guestConfirmSchema>;
