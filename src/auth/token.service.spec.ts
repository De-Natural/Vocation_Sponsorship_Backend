import { generateKeyPairSync } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { AppConfig } from '../config/configuration.js';
import { RedisService } from '../redis/redis.module.js';
import { JwtAuthGuard } from '../common/auth/jwt-auth.guard.js';
import { TokenService, ttlToSeconds } from './token.service.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const config = {
  redisUrl: undefined, // in-memory store
  jwt: { privateKey, publicKey, accessTtl: '15m', refreshTtlSeconds: 604_800 },
} as unknown as AppConfig;

const user = (id: string) => ({ id, role: 'RELIGIOUS' as const, isApproved: true });

describe('signing someone out everywhere', () => {
  let tokens: TokenService;
  let guard: JwtAuthGuard;
  const T0 = new Date('2026-12-08T10:00:00Z');

  const call = (token: string) => {
    const req = { headers: { authorization: `Bearer ${token}` } };
    const ctx = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return guard.canActivate(ctx);
  };
  const at = (seconds: number) =>
    vi.setSystemTime(new Date(T0.getTime() + seconds * 1000));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(0);
    const jwt = new JwtService();
    tokens = new TokenService(jwt, new RedisService(config), config);
    const reflector = { getAllAndOverride: () => false } as unknown as Reflector;
    guard = new JwtAuthGuard(jwt, reflector, tokens, config);
  });

  afterEach(() => vi.useRealTimers());

  it('refuses an access token issued before the sign-out', async () => {
    const before = await tokens.signAccessToken(user('u1'));
    await expect(call(before)).resolves.toBe(true);

    at(60);
    await tokens.revokeAllFor('u1');

    await expect(call(before)).rejects.toMatchObject({ status: 401 });
  });

  it('accepts a token issued after the sign-out (signing in again)', async () => {
    await tokens.revokeAllFor('u1');
    at(5);
    const after = await tokens.signAccessToken(user('u1'));
    await expect(call(after)).resolves.toBe(true);
  });

  it('leaves other people signed in', async () => {
    const other = await tokens.signAccessToken(user('u2'));
    at(60);
    await tokens.revokeAllFor('u1');
    await expect(call(other)).resolves.toBe(true);
  });

  it('also ends the refresh token', async () => {
    const refresh = await tokens.issueRefreshToken('u1');
    await tokens.revokeAllFor('u1');
    await expect(tokens.rotateRefreshToken(refresh)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('forgets the mark once every old access token has expired', async () => {
    const before = await tokens.signAccessToken(user('u1'));
    at(60);
    await tokens.revokeAllFor('u1');
    at(60 + 15 * 60 + 61);
    expect(await tokens.isAccessRevoked('u1', 0)).toBe(false);
    // The old token is refused by its own expiry instead.
    await expect(call(before)).rejects.toMatchObject({ status: 401 });
  });
});

describe('ttlToSeconds', () => {
  it.each([
    ['15m', 900],
    ['2h', 7200],
    ['30s', 30],
    ['900', 900],
    ['1d', 86_400],
    ['soon', 86_400],
  ])('%s → %i', (ttl, seconds) => {
    expect(ttlToSeconds(ttl)).toBe(seconds);
  });
});
