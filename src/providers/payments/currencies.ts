/**
 * Currencies a donor can pay in with Stripe. The platform itself is naira
 * only: every gift is converted as it comes in.
 */
export const STRIPE_CURRENCIES = new Set(
  (
    'NGN USD EUR GBP CAD AUD GHS ZAR KES AED AFN ALL AMD ANG AOA ARS AWG AZN BAM BBD BDT BHD BIF BMD BND ' +
    'BOB BRL BSD BWP BYN BZD CDF CHF CLP CNY COP CRC CVE CZK DJF DKK DOP DZD EGP ETB FJD FKP GEL GIP GMD ' +
    'GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR ISK JMD JOD JPY KGS KHR KMF KRW KWD KYD KZT LAK LBP LKR LRD ' +
    'LSL MAD MDL MGA MKD MMK MNT MOP MUR MVR MWK MXN MYR MZN NAD NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR ' +
    'PLN PYG QAR RON RSD RWF SAR SBD SCR SEK SGD SHP SLE SOS SRD STD SZL THB TJS TND TOP TRY TTD TWD TZS ' +
    'UAH UGX UYU UZS VND VUV WST XAF XCD XOF XPF YER ZMW'
  ).split(' '),
);

/** Stripe takes these in whole units. */
const ZERO_DECIMAL = new Set(
  'BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' '),
);
/** Sent to Stripe x100, but the cents must be 00. */
const WHOLE_ONLY = new Set(['ISK', 'UGX']);
/** Stripe takes these x1000, with a last digit of 0. */
const THREE_DECIMAL = new Set('BHD JOD KWD OMR TND'.split(' '));

/** True when a donor can't pay a fraction of this currency. */
export const wholeUnitsOnly = (currency: string) =>
  ZERO_DECIMAL.has(currency) || WHOLE_ONLY.has(currency);

/** Our "units x 100" → the number Stripe expects. */
export function toStripeAmount(cents: number, currency: string): number {
  if (ZERO_DECIMAL.has(currency)) return Math.round(cents / 100);
  if (THREE_DECIMAL.has(currency)) return cents * 10;
  return cents;
}

export function fromStripeAmount(amount: number, currency: string): number {
  if (ZERO_DECIMAL.has(currency)) return amount * 100;
  if (THREE_DECIMAL.has(currency)) return Math.round(amount / 10);
  return amount;
}
