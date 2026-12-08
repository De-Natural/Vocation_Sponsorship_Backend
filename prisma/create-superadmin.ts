/**
 * Create (or promote) the Super-Admin account — idempotent, safe to re-run.
 *
 *   npm run db:superadmin
 *
 * Reads SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD / SEED_SUPERADMIN_NAME
 * from the environment. If the account exists it is promoted to SUPERADMIN and
 * re-activated; its password is only set when the account is first created.
 * Unlike `npm run db:seed`, this touches nothing else in the database.
 */
import 'dotenv/config';
import bcrypt from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

async function main() {
  const email = process.env.SEED_SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_SUPERADMIN_PASSWORD;
  const name = process.env.SEED_SUPERADMIN_NAME?.trim() || 'Super Administrator';
  if (!email || !password) {
    throw new Error('Set SEED_SUPERADMIN_EMAIL and SEED_SUPERADMIN_PASSWORD in .env first.');
  }
  if (password.length < 12) {
    throw new Error('SEED_SUPERADMIN_PASSWORD must be at least 12 characters.');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing && existing.role !== 'ADMIN' && existing.role !== 'SUPERADMIN') {
      throw new Error(`${email} belongs to a ${existing.role} account — use a different email.`);
    }
    await prisma.user.upsert({
      where: { email },
      update: { role: 'SUPERADMIN', isSuspended: false, name: existing?.name ?? name },
      create: {
        email,
        passwordHash: await bcrypt.hash(password, 12),
        role: 'SUPERADMIN',
        name,
        isVerified: true,
        isApproved: true,
      },
    });
    console.log(`✔ Super-Admin ${existing ? 'updated' : 'created'}: ${email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(`✖ ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
