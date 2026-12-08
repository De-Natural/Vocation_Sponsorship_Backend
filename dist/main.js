import { NestFactory } from '@nestjs/core';
import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { join } from 'path';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule, ObserveInstrument } from './app.module.js';
import { APP_CONFIG } from './config/configuration.js';
async function bootstrap() {
    const app = await NestFactory.create(AppModule, {
        rawBody: true,
        instrument: ObserveInstrument,
    });
    const config = app.get(APP_CONFIG);
    const logger = new Logger('Bootstrap');
    const trustProxy = process.env.TRUST_PROXY ?? 'loopback';
    app.set('trust proxy', /^\d+$/.test(trustProxy) ? parseInt(trustProxy, 10) : trustProxy);
    app.use(helmet({
        crossOriginResourcePolicy: { policy: 'cross-origin' },
    }));
    app.use(cookieParser());
    app.enableCors({
        origin: config.frontendUrl,
        credentials: true,
        methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
    });
    for (const bucket of ['photos', 'attachments']) {
        app.useStaticAssets(join(process.cwd(), 'storage', bucket), {
            prefix: `/storage/${bucket}/`,
        });
    }
    app.setGlobalPrefix('api');
    app.enableShutdownHooks();
    await app.listen(config.port);
    logger.log(`API listening on ${config.apiUrl} (prefix /api)`);
    logger.log(`Provider mode: ${config.providerMode.toUpperCase()} · env: ${config.nodeEnv}`);
    if (config.clock.nowOverride) {
        logger.warn(`Clock frozen at ${config.clock.nowOverride.toISOString()} (NOW_OVERRIDE)`);
    }
}
await bootstrap();
//# sourceMappingURL=main.js.map