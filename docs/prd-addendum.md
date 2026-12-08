# PRD addendum: decisions that replace parts of the PRDs

1. **Naira is the only platform currency.** Bills, totals, fees, reports and
   withdrawals are in naira. **Paystack handles every payment** (decided
   2026-12-04): donors abroad pay with their foreign card, charged in naira, and
   their own bank converts. Stripe (pay in any currency, converted at the
   online rate) is built in but stays off until its keys are set.
2. **Exchange rates come from the internet automatically** (refreshed daily).
   No one, including the Super-Admin, can set them. A rate older than 3 days is
   not used: the donor is asked to pay in naira or try later.
3. **Platform fee: 5% by default**, deducted from the gift. Only the Super-Admin
   can change it.
4. **Email code once, at sign-up.** An unverified account can't sign in.
5. **Approval belongs to admins**: approve or reject one student, approve all
   waiting students, or switch on auto-approve. Auto-approve needs a verified
   email, a biography and at least one document.
6. **Monthly gifts** charge the saved card each month. When the chosen bill is
   funded the gift goes to the student's next due bill; with none left, nothing
   is charged. A declined card is tried again after 3 days and paused after 3
   failures.
7. **Simulated money can't be withdrawn as real money.** With live payouts only
   gifts confirmed by a live gateway count.
