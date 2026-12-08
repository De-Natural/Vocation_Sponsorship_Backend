# Vocation Sponsorship Backend

The API for the Vocation Sponsorship Platform (NestJS 12, Prisma 7, PostgreSQL).

## Run it on your computer

1. `npm install`
2. Put a PostgreSQL address in `.env` as `DATABASE_URL` (see `.env.example`).
   `docker compose up -d` starts one at
   `postgresql://vocation:vocation@localhost:5440/vocation_sponsorship`.
3. `npm run db:deploy` creates the tables.
4. Set `SEED_SUPERADMIN_EMAIL` and `SEED_SUPERADMIN_PASSWORD` in `.env`, then
   `npm run db:superadmin`.
5. Optional demo students and gifts: `npm run db:seed` (never on the real site).
6. `npm run start:dev` serves http://localhost:4000/api

Until keys are added, payments, payouts, SMS and emails are simulated. Emails
(including the sign-up code) are printed in the server window.

## Going live

Set `NODE_ENV=production`, `PROVIDER_MODE=live`, `REDIS_URL`, the JWT keys and
the Paystack, email and Termii keys. `PAYOUT_MODE=live` is separate and
sends real money. Start with a new, empty database.

Paystack takes every gift, including cards issued abroad: they are charged in
naira and the giver's bank converts. Stripe is built in but stays off until
`STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` are set; then givers can also
pay in their own currency, with no code change.

| Webhook | Address |
| --- | --- |
| Paystack (gifts and transfers) | `/api/payments/webhooks/paystack` |
| Stripe (only if switched on) | `/api/payments/webhooks/stripe` |

## Rules worth knowing

- Every amount is naira, stored in kobo. A gift in another currency keeps what
  the card was charged and the online rate used.
- A gift is credited only in `PaymentsService.apply()`, from what the gateway
  itself reports.
- Verification documents are private: staff open them through short-lived links.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run test:e2e`
(the last needs `TEST_DATABASE_URL`, an empty throw-away database).
