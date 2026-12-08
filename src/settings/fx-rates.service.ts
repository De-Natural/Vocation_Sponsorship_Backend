import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../redis/redis.module.js';

/**
 * Live exchange rates into naira (naira per 1 unit of each currency).
 *
 * Fetched from the internet on start-up and every day, with a second free
 * source as backup. No one on the platform can set or change a rate.
 */
export interface LiveFxRates {
  /** e.g. { USD: 1367.64, GBP: 1791.1, EUR: 1501.04, GHS: 115.88 } */
  rates: Record<string, number>;
  /** When the provider last updated these rates (ISO). */
  updatedAt: string;
  /** When we fetched them (ISO). */
  fetchedAt: string;
  source: string;
}

const REDIS_KEY = 'fx:live:ngn';
/** Kept a week so a provider outage never wipes rates; refreshed daily. */
const KEEP_SECONDS = 7 * 24 * 3600;
/** Refetch when older than this. */
const STALE_MS = 12 * 3600 * 1000;
/** Never convert a gift at a rate older than this. */
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;

@Injectable()
export class FxRatesService {
  private readonly logger = new Logger(FxRatesService.name);
  private memo: { value: LiveFxRates | null; at: number } | null = null;

  constructor(private readonly redis: RedisService) {}

  /** Naira per 1 unit of `currency`; null when there is no recent rate. */
  async nairaRate(currency: string): Promise<number | null> {
    if (currency === 'NGN') return 1;
    const live = await this.refreshIfStale();
    if (!live || Date.now() - new Date(live.fetchedAt).getTime() > MAX_AGE_MS) return null;
    return live.rates[currency] ?? null;
  }

  /** The stored live rates (memoised for a minute), or null if never fetched. */
  async current(): Promise<LiveFxRates | null> {
    if (this.memo && Date.now() - this.memo.at < 60_000) return this.memo.value;
    let value: LiveFxRates | null = null;
    try {
      const raw = await this.redis.get(REDIS_KEY);
      value = raw ? (JSON.parse(raw) as LiveFxRates) : null;
    } catch (err) {
      this.logger.warn(`Could not read live rates: ${(err as Error).message}`);
    }
    this.memo = { value, at: Date.now() };
    return value;
  }

  /** Refetch when missing or older than 12 h. Never throws. */
  async refreshIfStale(): Promise<LiveFxRates | null> {
    const cur = await this.current();
    if (cur && Date.now() - new Date(cur.fetchedAt).getTime() < STALE_MS) return cur;
    // A failing source is tried at most once a minute.
    if (Date.now() - this.lastAttempt < 60_000) return cur;
    return this.refresh();
  }

  private lastAttempt = 0;

  /** Fetch fresh rates (primary source, then backup) and store them. Never throws. */
  async refresh(): Promise<LiveFxRates | null> {
    this.lastAttempt = Date.now();
    for (const fetcher of [() => this.fromExchangeRateApi(), () => this.fromCurrencyApi()]) {
      try {
        const value = await fetcher();
        await this.redis.set(REDIS_KEY, JSON.stringify(value), KEEP_SECONDS);
        this.memo = { value, at: Date.now() };
        this.logger.log(
          `Live rates updated from ${value.source}: 1 USD = ₦${value.rates.USD} (${Object.keys(value.rates).length} currencies)`,
        );
        return value;
      } catch (err) {
        this.logger.warn(`Live rate source failed: ${(err as Error).message}`);
      }
    }
    this.logger.error('All live rate sources failed; keeping the last stored rates');
    return this.current();
  }

  /** ExchangeRate-API open access: rates per 1 USD. */
  private async fromExchangeRateApi(): Promise<LiveFxRates> {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(15_000) });
    const j = (await res.json()) as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number };
    if (!res.ok || j.result !== 'success' || !j.rates) throw new Error(`ExchangeRate-API: HTTP ${res.status}`);
    return this.build(j.rates, j.time_last_update_unix ? new Date(j.time_last_update_unix * 1000) : new Date(), 'ExchangeRate-API');
  }

  /** fawazahmed0 currency-api (backup): rates per 1 USD, lower-case codes. */
  private async fromCurrencyApi(): Promise<LiveFxRates> {
    const res = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', {
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await res.json()) as { date?: string; usd?: Record<string, number> };
    if (!res.ok || !j.usd) throw new Error(`currency-api: HTTP ${res.status}`);
    const perUsd = Object.fromEntries(Object.entries(j.usd).map(([k, v]) => [k.toUpperCase(), v]));
    return this.build(perUsd, j.date ? new Date(`${j.date}T00:00:00Z`) : new Date(), 'currency-api');
  }

  /** Turn "units per 1 USD" into "naira per 1 unit", with sanity checks. */
  private build(perUsd: Record<string, number>, updated: Date, source: string): LiveFxRates {
    const ngnPerUsd = Number(perUsd.NGN);
    // Guard against a broken feed: the naira has been far inside this range.
    if (!(ngnPerUsd > 100 && ngnPerUsd < 100_000)) throw new Error(`${source}: implausible NGN rate ${perUsd.NGN}`);
    const rates: Record<string, number> = {};
    for (const [c, v] of Object.entries(perUsd)) {
      const perUnit = Number(v);
      if (/^[A-Z]{3}$/.test(c) && c !== 'NGN' && perUnit > 0) {
        rates[c] = Number((ngnPerUsd / perUnit).toPrecision(7));
      }
    }
    if (!rates.USD) throw new Error(`${source}: no USD rate`);
    return { rates, updatedAt: updated.toISOString(), fetchedAt: new Date().toISOString(), source };
  }
}
