import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../config/configuration.js';

/**
 * Short-lived data: sign-in sessions, rate limits and exchange rates.
 *
 * Uses Redis when REDIS_URL is set. Without it (development only) everything
 * is kept in memory, so people are signed out when the server restarts.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;
  private readonly memory = new Map<string, { value: string; expires: number }>();

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = config.redisUrl
      ? new Redis(config.redisUrl, {
          maxRetriesPerRequest: null,
          lazyConnect: true,
        })
      : null;
    this.client?.on('error', (err: Error) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      this.logger.warn('REDIS_URL is not set: keeping sessions in memory');
      return;
    }
    await this.client.connect();
    this.logger.log('Connected to Redis');
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit();
  }

  private peek(key: string): { value: string; expires: number } | undefined {
    const entry = this.memory.get(key);
    if (entry && entry.expires <= Date.now()) {
      this.memory.delete(key);
      return undefined;
    }
    return entry;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.client) {
      const expires = ttlSeconds ? Date.now() + ttlSeconds * 1000 : Infinity;
      this.memory.set(key, { value, expires });
    } else if (ttlSeconds) {
      await this.client.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, value);
    }
  }

  async get(key: string): Promise<string | null> {
    return this.client ? this.client.get(key) : (this.peek(key)?.value ?? null);
  }

  /** True when the key existed. */
  async del(key: string): Promise<boolean> {
    if (this.client) return (await this.client.del(key)) > 0;
    const existed = !!this.peek(key);
    this.memory.delete(key);
    return existed;
  }

  /** Delete the keys under `prefix` that `match` accepts; returns how many. */
  async deleteMatching(
    prefix: string,
    match: (key: string) => boolean,
  ): Promise<number> {
    let deleted = 0;
    if (!this.client) {
      for (const key of [...this.memory.keys()]) {
        if (key.startsWith(prefix) && match(key) && this.memory.delete(key)) {
          deleted += 1;
        }
      }
      return deleted;
    }
    const stream = this.client.scanStream({ match: `${prefix}*`, count: 200 });
    for await (const keys of stream as AsyncIterable<string[]>) {
      const drop = keys.filter(match);
      if (drop.length) deleted += await this.client.del(...drop);
    }
    return deleted;
  }

  /** Hits in the current fixed window; the first hit starts it. */
  async incrWithWindow(key: string, windowSeconds: number): Promise<number> {
    if (this.client) {
      const count = await this.client.incr(key);
      if (count === 1) await this.client.expire(key, windowSeconds);
      return count;
    }
    const entry = this.peek(key) ?? {
      value: '0',
      expires: Date.now() + windowSeconds * 1000,
    };
    entry.value = String(Number(entry.value) + 1);
    this.memory.set(key, entry);
    return Number(entry.value);
  }
}

@Global()
@Module({
  providers: [RedisService],
  exports: [RedisService],
})
export class RedisModule {}
