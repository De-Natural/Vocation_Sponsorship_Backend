import { NestFactory } from '@nestjs/core';
import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule, ObserveInstrument } from './app.module.js';
import { APP_CONFIG, AppConfig } from './config/configuration.js';

/**
 * Application entrypoint (PRD §9).
 *
 * Notable bootstrap choices:
 *  - `rawBody: true` — the payment webhook controller verifies gateway
 *    signatures against the exact bytes received, so it needs `req.rawBody`.
 *  - Static `/storage` handler — the local-disk upload stub serves files from
 *    ./storage; this route sits OUTSIDE the `/api` prefix, matching the URLs
 *    the storage provider hands back.
 *  - Global guards / interceptor / filter are registered inside AppModule via
 *    APP_GUARD / APP_INTERCEPTOR / APP_FILTER, so they are NOT re-registered
 *    here (doing so would run them twice).
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    instrument: ObserveInstrument,
  });

  const config = app.get<AppConfig>(APP_CONFIG);
  const logger = new Logger('Bootstrap');

  // The frontend proxies /api/* through Next.js, so requests arrive from
  // that server. Trusting it lets req.ip come from X-Forwarded-For, which
  // keeps the per-IP rate limits per client instead of one shared bucket.
  // Default "loopback" covers a local Next dev server; in production set
  // TRUST_PROXY to the number of proxy hops (e.g. 1 or 2) or a subnet list.
  const trustProxy = process.env.TRUST_PROXY ?? 'loopback';
  app.set(
    'trust proxy',
    /^\d+$/.test(trustProxy) ? parseInt(trustProxy, 10) : trustProxy,
  );

  // Security headers. crossOriginResourcePolicy is relaxed so the frontend
  // (a different origin) can load uploaded images served from /storage.
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Signed refresh-token cookies are httpOnly; the parser reads them back.
  app.use(cookieParser());

  // The SPA calls the API from its own origin with credentials (refresh cookie).
  app.enableCors({
    origin: config.frontendUrl,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  // Only profile photos and message pictures are public. Verification documents
  // are served by FilesController with a signed, expiring link.
  for (const bucket of ['photos', 'attachments']) {
    app.useStaticAssets(join(process.cwd(), 'storage', bucket), {
      prefix: `/storage/${bucket}/`,
    });
  }

  // Every controller route lives under /api; /storage above is unaffected.
  app.setGlobalPrefix('api');

  app.enableShutdownHooks();
  await app.listen(config.port);
  logger.log(`API listening on ${config.apiUrl} (prefix /api)`);
  logger.log(
    `Provider mode: ${config.providerMode.toUpperCase()} · env: ${config.nodeEnv}`,
  );
  if (config.clock.nowOverride) {
    logger.warn(
      `Clock frozen at ${config.clock.nowOverride.toISOString()} (NOW_OVERRIDE)`,
    );
  }
}

await bootstrap();
