import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import bcrypt from 'bcrypt';
import cookieParser from 'cookie-parser';
import { createHmac } from 'crypto';
import request from 'supertest';
import type { SendEmailInput } from '../src/providers/email/email.interface.js';

/**
 * Whole journeys through the real API and a real PostgreSQL database.
 * TEST_DATABASE_URL must be a throw-away database: it is emptied first.
 */
const url = process.env.TEST_DATABASE_URL;
const PASSWORD = 'Correct-Horse-9';
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.alloc(64),
]);
const inDays = (n: number) =>
  new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!url)('Vocation Sponsorship API', () => {
  let app: NestExpressApplication;
  let prisma: import('../src/prisma/prisma.module.js').PrismaService;
  let redis: import('../src/redis/redis.module.js').RedisService;
  let jobs: import('../src/jobs/jobs.service.js').JobsService;
  let fx: import('../src/settings/fx-rates.service.js').FxRatesService;
  const mail: SendEmailInput[] = [];

  const api = () => request(app.getHttpServer());
  const lastMail = (to: string, template: string) =>
    mail.filter((m) => m.to === to && m.template === template).at(-1);
  const login = async (email: string, password = PASSWORD) => {
    await redis.deleteMatching('', (k) => k.includes('login'));
    return api().post('/api/auth/login').send({ email, password });
  };
  const tokenFor = async (email: string) => {
    const res = await login(email);
    expect(res.body).toMatchObject({ success: true });
    return `Bearer ${res.body.data.accessToken}`;
  };
  const signUp = async (email: string, body: object) => {
    await redis.deleteMatching('', (k) => k.includes('register') || k.includes('otp'));
    await api()
      .post('/api/auth/register')
      .send({ email, password: PASSWORD, country: 'Nigeria', ...body })
      .expect(201);
    return String(lastMail(email, 'email-otp')?.data?.code);
  };
  const student = {
    role: 'student',
    fullName: 'Brother Test Okafor',
    formationStage: 'Novice',
    congregation: 'Test Congregation',
    school: 'Test Seminary',
  };

  let studentAuth: string;
  let sponsorAuth: string;
  let adminAuth: string;
  let superAuth: string;
  let studentId: string;
  let billId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.PROVIDER_MODE = 'stub';
    // Stripe is offered only with keys; dummy ones switch on its test version.
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    delete process.env.REDIS_URL;
    const { AppModule } = await import('../src/app.module.js');
    const { PrismaService } = await import('../src/prisma/prisma.module.js');
    const { RedisService } = await import('../src/redis/redis.module.js');
    const { JobsService } = await import('../src/jobs/jobs.service.js');
    const { FxRatesService } = await import('../src/settings/fx-rates.service.js');
    const { EMAIL_PROVIDER } = await import('../src/providers/email/email.interface.js');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMAIL_PROVIDER)
      .useValue({ send: async (m: SendEmailInput) => void mail.push(m) })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    app.use(cookieParser());
    app.setGlobalPrefix('api');
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    jobs = app.get(JobsService);
    fx = app.get(FxRatesService);
    vi.spyOn(fx, 'nairaRate').mockImplementation(async (c: string) =>
      c === 'NGN' ? 1 : c === 'USD' ? 1500 : c === 'JPY' ? 10 : null,
    );
    await app.init();

    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`,
    );
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const role of ['ADMIN', 'SUPERADMIN'] as const) {
      await prisma.user.create({
        data: {
          email: `${role.toLowerCase()}@example.com`,
          passwordHash,
          role,
          isVerified: true,
          isApproved: true,
        },
      });
    }
  }, 60_000);

  afterAll(() => app?.close());

  // ───────────────────────── accounts

  it('asks for the email code once, then signs in with the password only', async () => {
    const code = await signUp('student@example.com', student);
    const before = await login('student@example.com');
    expect(before.status).toBe(403);
    expect(before.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await login('student@example.com', 'wrong')).body.error.code).toBe(
      'INVALID_CREDENTIALS',
    );

    const wrong = code === '000000' ? '111111' : '000000';
    await api()
      .post('/api/auth/verify-email-otp')
      .send({ email: 'student@example.com', code: wrong })
      .expect(400);
    await api()
      .post('/api/auth/verify-email-otp')
      .send({ email: 'student@example.com', code })
      .expect(201);
    expect(lastMail('admin@example.com', 'new-student-submission')).toBeTruthy();

    studentAuth = await tokenFor('student@example.com');
    await tokenFor('student@example.com'); // no second code
    adminAuth = await tokenFor('admin@example.com');
    superAuth = await tokenFor('superadmin@example.com');

    const sponsorCode = await signUp('sponsor@example.com', {
      role: 'sponsor',
      fullName: 'Ada Sponsor',
    });
    await api()
      .post('/api/auth/verify-email-otp')
      .send({ email: 'sponsor@example.com', code: sponsorCode })
      .expect(201);
    sponsorAuth = await tokenFor('sponsor@example.com');
  });

  it('treats a visitor without a session as signed out', async () => {
    await api().post('/api/auth/refresh').send({}).expect(401);
  });

  it('keeps two tabs signed in when both renew the session at once', async () => {
    const cookie = (await login('sponsor@example.com')).headers['set-cookie'] as unknown as string[];
    const renew = () => api().post('/api/auth/refresh').set('Cookie', cookie).send({});
    const [a, b] = await Promise.all([renew(), renew()]);
    expect([a.status, b.status]).toEqual([201, 201]);
  });

  it('never lets anyone sign up as staff', async () => {
    await api()
      .post('/api/auth/register')
      .send({ email: 'x@example.com', password: PASSWORD, role: 'admin', fullName: 'Bad Actor' })
      .expect(400);
  });

  it('resets a password, once, and ends the old sessions', async () => {
    const old = (await login('sponsor@example.com')).headers['set-cookie'] as unknown as string[];
    await api().post('/api/auth/forgot-password').send({ email: 'sponsor@example.com' }).expect(201);
    const link = String(lastMail('sponsor@example.com', 'password-reset')?.data?.link);
    const token = new URL(link).searchParams.get('token');
    await api().post('/api/auth/reset-password').send({ token, password: 'Another-Pass-7' }).expect(201);
    await api().post('/api/auth/reset-password').send({ token, password: 'Third-Pass-77' }).expect(400);
    await api().post('/api/auth/refresh').set('Cookie', old).send({}).expect(401);
    expect((await login('sponsor@example.com')).status).toBe(401);
    const fresh = await login('sponsor@example.com', 'Another-Pass-7');
    expect(fresh.status).toBe(201);
    sponsorAuth = `Bearer ${fresh.body.data.accessToken}`;
  });

  // ───────────────────────── approval

  it('keeps documents private and refuses disguised files', async () => {
    await api()
      .post('/api/students/documents')
      .set('Authorization', studentAuth)
      .field('label', 'Admission Letter')
      .attach('file', Buffer.from('<script>alert(1)</script>....'), {
        filename: 'x.png',
        contentType: 'image/png',
      })
      .expect(400);
    await api()
      .post('/api/students/documents')
      .set('Authorization', studentAuth)
      .field('label', 'Admission Letter')
      .attach('file', PNG, { filename: 'x.png', contentType: 'image/png' })
      .expect(201);

    const queue = await api()
      .get('/api/admin/verifications')
      .set('Authorization', adminAuth)
      .expect(200);
    const row = queue.body.data[0];
    expect(row.documents).toHaveLength(1);
    const link = row.documents[0].url as string;
    await api().get(link).expect(200);
    await api().get(link.replace(/sig=.{4}/, 'sig=0000')).expect(403);
    await api().get(link.split('?')[0]).expect(403);
    await api().get('/api/admin/verifications').set('Authorization', studentAuth).expect(403);
  });

  it('shows a student only after approval, without private details', async () => {
    await api()
      .patch('/api/students/profile')
      .set('Authorization', studentAuth)
      .send({ biography: 'A calling to serve. '.repeat(10), dateOfBirth: '2000-01-02' })
      .expect(200);
    const bill = await api()
      .post('/api/bills')
      .set('Authorization', studentAuth)
      .send({ name: 'School Fees', category: 'School Fees', total: 200_000, dueDate: inDays(30) })
      .expect(201);
    billId = bill.body.data.id;
    const profile = await prisma.religiousProfile.findFirstOrThrow();
    studentId = profile.id;

    await api().get(`/api/students/${profile.slug}`).expect(404);
    await api().get(`/api/bills/${billId}`).expect(404);
    expect((await api().get('/api/students')).body.data).toHaveLength(0);

    const res = await api()
      .post('/api/admin/verify-all')
      .set('Authorization', adminAuth)
      .expect(201);
    expect(res.body.data.approved).toBe(1);
    const open = await api().get(`/api/students/${profile.slug}`).expect(200);
    expect(open.body.data.dateOfBirth).toBeUndefined();
    await api().get(`/api/bills/${billId}`).expect(200);
  });

  it('lets an admin, not only the super-admin, switch auto-approve on', async () => {
    await api()
      .patch('/api/admin/settings')
      .set('Authorization', adminAuth)
      .send({ autoApprove: true })
      .expect(200);
    const code = await signUp('second@example.com', { ...student, fullName: 'Sister Second Eze' });
    await api().post('/api/auth/verify-email-otp').send({ email: 'second@example.com', code }).expect(201);
    const auth = await tokenFor('second@example.com');
    await api()
      .patch('/api/students/profile')
      .set('Authorization', auth)
      .send({ biography: 'A calling to serve. '.repeat(10) })
      .expect(200);
    const state = () =>
      prisma.religiousProfile
        .findFirstOrThrow({ where: { fullName: 'Sister Second Eze' } })
        .then((p) => p.verificationState);
    expect(await state()).toBe('PENDING'); // no document yet
    await api()
      .post('/api/students/documents')
      .set('Authorization', auth)
      .field('label', 'Formation ID')
      .attach('file', PNG, { filename: 'x.png', contentType: 'image/png' })
      .expect(201);
    expect(await state()).toBe('VERIFIED');
  });

  it('gives no one control of exchange rates, and fees only to the super-admin', async () => {
    const settings = await api()
      .get('/api/admin/settings')
      .set('Authorization', superAuth)
      .expect(200);
    expect(JSON.stringify(settings.body)).not.toMatch(/fx|rates|defaultCurrency/i);
    expect(settings.body.data.platformFeePercent).toBe(5);
    await api()
      .patch('/api/admin/settings')
      .set('Authorization', adminAuth)
      .send({ platformFeePercent: 50 })
      .expect(403);
  });

  // ───────────────────────── money

  const give = async (body: object, path = 'intent', auth = sponsorAuth) =>
    api()
      .post(`/api/payments/${path}`)
      .set('Authorization', auth)
      .send({ billId, ...body });

  it('converts a dollar gift to naira and takes 5% from it', async () => {
    const intent = await give({ amount: 10, currency: 'USD', method: 'card' });
    expect(intent.body.data).toMatchObject({
      amount: 15_000,
      chargeAmount: 10,
      chargeCurrency: 'USD',
      simulated: true,
    });
    const confirm = { paymentId: intent.body.data.paymentId, simulate: 'success' };
    // Pressed twice at the same moment: counted once.
    await Promise.all(
      [1, 2, 3].map(() =>
        api().post('/api/payments/confirm').set('Authorization', sponsorAuth).send(confirm),
      ),
    );
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
    expect(bill.raisedCents).toBe(1_425_000); // ₦14,250
    expect(lastMail('sponsor@example.com', 'payment-receipt')?.data?.charged).toBe('USD 10.00');

    const dash = await api()
      .get('/api/students/me/dashboard')
      .set('Authorization', studentAuth)
      .expect(200);
    expect(JSON.stringify(dash.body)).not.toContain('USD');
  });

  it('refuses gifts that are too small, unsupported or on a wrong gateway', async () => {
    expect((await give({ amount: 10 })).body.error.code).toBe('GIFT_BELOW_MINIMUM');
    expect((await give({ amount: 10, currency: 'USD' })).body.error.code).toBe('CURRENCY_NOT_SUPPORTED');
    expect((await give({ amount: 10, currency: 'XXX', method: 'card' })).body.error.code).toBe('CURRENCY_NOT_SUPPORTED');
    expect((await give({ amount: 500.5, currency: 'JPY', method: 'card' })).body.error.code).toBe('WHOLE_AMOUNT_REQUIRED');
  });

  it('lets a guest give, and only the guest confirm it', async () => {
    const intent = await api()
      .post('/api/payments/guest/intent')
      .send({ billId, amount: 20_000, name: 'Guest Giver', email: 'guest@example.com' })
      .expect(201);
    const { paymentId, clientSecret } = intent.body.data;
    await api()
      .post('/api/payments/guest/confirm')
      .send({ paymentId, clientSecret: 'guess', simulate: 'success' })
      .expect(404);
    const done = await api()
      .post('/api/payments/guest/confirm')
      .send({ paymentId, clientSecret, simulate: 'success' })
      .expect(201);
    expect(done.body.data.status).toBe('Confirmed');
    expect(lastMail('guest@example.com', 'payment-receipt')).toBeTruthy();
  });

  it('accepts no webhooks while payments are simulated', async () => {
    const body = JSON.stringify({ event: 'charge.success', data: { amount: 1 } });
    for (const key of ['', 'undefined']) {
      await api()
        .post('/api/payments/webhooks/paystack')
        .set('Content-Type', 'application/json')
        .set('x-paystack-signature', createHmac('sha512', key).update(body).digest('hex'))
        .send(body)
        .expect(401);
    }
  });

  it('charges a monthly gift once a month and pauses after three declines', async () => {
    const start = await give({ amount: 10_000 }, 'recurring');
    const { paymentId, sponsorshipId } = start.body.data;
    const mine = () =>
      api().get('/api/sponsors/me/recurring').set('Authorization', sponsorAuth);
    expect((await mine()).body.data).toHaveLength(0); // not started yet
    await api()
      .post('/api/payments/confirm')
      .set('Authorization', sponsorAuth)
      .send({ paymentId, simulate: 'success' })
      .expect(201);
    expect((await mine()).body.data).toHaveLength(1);

    const makeDue = () =>
      prisma.sponsorship.update({
        where: { id: sponsorshipId },
        data: { nextChargeDate: new Date(Date.now() - 1000) },
      });
    await makeDue();
    const runs = await Promise.all([jobs.runRecurringCharges(), jobs.runRecurringCharges()]);
    expect(runs.reduce((n, r) => n + r.charged, 0)).toBe(1);
    expect((await jobs.runRecurringCharges()).due).toBe(0);
    expect(await prisma.payment.count({ where: { sponsorshipId, status: 'CONFIRMED' } })).toBe(2);

    const { PAYSTACK_GATEWAY } = await import(
      '../src/providers/payments/gateway.interface.js'
    );
    const spy = vi
      .spyOn(app.get(PAYSTACK_GATEWAY), 'chargeSavedCard')
      .mockImplementation(async (i: any) => ({
        state: 'failed',
        gatewayTxId: '',
        paymentId: i.paymentId,
        amountCents: i.amountCents,
        currency: i.currency,
        livemode: false,
        failureReason: 'declined',
      }));
    for (let i = 0; i < 3; i++) {
      await makeDue();
      await jobs.runRecurringCharges();
    }
    spy.mockRestore();
    const sub = await prisma.sponsorship.findUniqueOrThrow({ where: { id: sponsorshipId } });
    expect(sub.status).toBe('PAUSED');
    await api()
      .patch(`/api/recurring/${sponsorshipId}/resume`)
      .set('Authorization', sponsorAuth)
      .expect(200);
  });

  it('withdraws naira with an SMS code and never more than the balance', async () => {
    const post = (path: string, body: object) =>
      api().post(`/api/withdrawals${path}`).set('Authorization', studentAuth).send(body);
    const phone = await post('/phone/send-otp', { phone: '08031234567' });
    await post('/phone/verify', { code: phone.body.data.testCode }).expect(201);
    const banks = await api().get('/api/withdrawals/banks').set('Authorization', studentAuth);
    const account = await post('/account', {
      bankCode: banks.body.data[0].code,
      accountNumber: '0123456789',
    });
    await post('/account/confirm', { code: account.body.data.testCode }).expect(201);

    const summary = () =>
      api()
        .get('/api/withdrawals/me')
        .set('Authorization', studentAuth)
        .then((r) => r.body.data);
    const { available } = await summary();
    // 95% of 15,000 + 20,000 + 10,000 + 10,000
    expect(available).toBe(52_250);
    expect((await post('', { amount: available + 1 })).body.error.code).toBe('INSUFFICIENT_BALANCE');

    const w = await post('', { amount: 50_000 });
    const confirm = () =>
      post(`/${w.body.data.withdrawal.id}/confirm`, { code: w.body.data.testCode });
    const results = await Promise.all([confirm(), confirm()]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await summary()).available).toBe(2_250);
    expect(studentId).toBeTruthy();
  });

  it('shows staff naira totals, reports and a safe CSV', async () => {
    for (const path of ['kpis', 'overview', 'transactions', 'reports']) {
      await api().get(`/api/admin/${path}`).set('Authorization', adminAuth).expect(200);
    }
    const csv = await api()
      .get('/api/admin/transactions/export')
      .set('Authorization', adminAuth)
      .expect(200);
    expect(csv.text).toContain('Amount (NGN)');
    for (const kind of ['platform', 'monthly', 'congregation']) {
      const report = await api()
        .post('/api/admin/reports')
        .set('Authorization', adminAuth)
        .send({ kind, congregation: 'Test Congregation', month: inDays(0).slice(0, 7) })
        .expect(201);
      const pdf = await api()
        .get(`/api/admin/reports/${report.body.data.id}/pdf`)
        .set('Authorization', adminAuth)
        .expect(200);
      expect(pdf.headers['content-type']).toContain('pdf');
    }
    for (const path of ['overview', 'admins', 'users', 'activity']) {
      await api().get(`/api/superadmin/${path}`).set('Authorization', superAuth).expect(200);
      await api().get(`/api/superadmin/${path}`).set('Authorization', adminAuth).expect(403);
    }
    await api().get('/api/stats/platform').expect(200);
    await api().get('/api/payments/options').expect(200);
  });

  it('locks everyone but the super-admin out during maintenance', async () => {
    await api()
      .patch('/api/admin/settings')
      .set('Authorization', superAuth)
      .send({ maintenanceMode: true })
      .expect(200);
    expect((await login('student@example.com')).status).toBe(503);
    expect((await login('superadmin@example.com')).status).toBe(201);
    await api()
      .patch('/api/admin/settings')
      .set('Authorization', superAuth)
      .send({ maintenanceMode: false })
      .expect(200);
  });
});
