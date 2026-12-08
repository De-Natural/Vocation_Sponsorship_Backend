/**
 * Demo data for trying the platform out (never for the real site).
 *
 *   npm run db:seed
 *
 * Everything is in naira. An admin is only created when SEED_ADMIN_EMAIL and
 * SEED_ADMIN_PASSWORD (12+ characters) are set: there is no default password.
 */
import 'dotenv/config';
import bcrypt from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type BillCategory,
  type Stage,
} from '../src/generated/prisma/client.js';

if (process.env.NODE_ENV === 'production') {
  console.error('The demo data must not be added to the real site.');
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const DAY = 86_400_000;
const daysFromNow = (n: number) => new Date(Date.now() + n * DAY);

const CONGREGATIONS = [
  'Consoler of the Agonizing Jesus Christ',
  'Two heart of Love',
  'Sisters of the Sacred Heart',
  'Little Lilies of Christ Sisters',
  'Order of Preachers (Dominicans)',
  'Missionary Society of St. Paul (MSP)',
  'Spiritans / Holy Ghost Fathers (CSSp)',
  'Franciscan Friars Minor',
  'Daughters of Divine Love (DDL)',
  'Eucharistic Heart of Jesus (EHJ)',
  'Immaculate Heart of Mary Sisters',
];

const SCHOOLS = [
  'St. Joseph Major Seminary',
  'Bigard Memorial Seminary',
  'SS. Peter & Paul Seminary',
  'Sacred Heart Novitiate',
  'St. Thomas Aquinas Major Seminary',
  'Veritas University',
  'St. Augustine Formation House',
];

const NAMES = [
  'Brother Emeka Okonkwo',
  'Sister Maria Adeyemi',
  'Brother Thomas Mensah',
  'Sister Grace Nwosu',
  'Brother Peter Achebe',
  'Sister Cecilia Okafor',
  'Brother John Baptiste',
  'Sister Anne Chukwu',
  'Brother Michael Eze',
  'Sister Rose Abara',
];

const STAGES: Stage[] = ['SEMINARIAN', 'NOVICE', 'POSTULANT'];

const BIOS = [
  'I entered formation three years ago after finishing my studies in the sciences. My heart was drawn to serve the poor and to preach the mercy of God. Each day of study and prayer deepens my conviction. With your support I can continue my journey toward the priesthood and one day serve a rural parish that has waited many years for a resident priest.',
  'From a young age I felt called to religious life through the example of the sisters who taught in my village. I am now in my novitiate year, learning to live in community, in prayer, and in service to children who have no one. Your generosity helps me stay in formation and become the sister God is calling me to be.',
  'I am the first in my family to pursue religious formation. The road has not been easy — my parents are farmers and cannot cover the seminary fees. Yet I trust in Providence and in the kindness of benefactors like you. I dream of becoming a missionary priest bringing the sacraments to remote communities.',
];

const P = (id: string, sig: number) =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=800&q=70&sig=${sig}`;
const PHOTOS = [
  P('photo-1507003211169-0a1dd7228f2d', 1),
  P('photo-1500648767791-00dcc994a43e', 2),
  P('photo-1531384441138-2736e62e0919', 3),
  P('photo-1519085360753-af0119f7cbe7', 4),
  P('photo-1506794778202-cad84cf45f1d', 5),
  P('photo-1544005313-94ddf0286df2', 6),
  P('photo-1502823403499-6ccfcf4fb453', 7),
  P('photo-1521119989659-a83eee488004', 8),
  P('photo-1500649297466-74794c70acfc', 9),
  P('photo-1487412720507-e7ab37603c6f', 10),
];

const cents = (units: number) => Math.round(units * 100);
const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

interface BillDef {
  name: string;
  category: BillCategory;
  total: number;
  raised: number;
  /** Days from today. */
  due: number;
  desc: string;
}

function billDefs(seed: number): BillDef[] {
  return [
    {
      name: 'School Fees',
      category: 'SCHOOL_FEES',
      total: 600000,
      raised: [600000, 320000, 150000, 490000][seed % 4],
      due: 60,
      desc: 'Tuition and boarding for the current formation session.',
    },
    {
      name: 'Medical & Health Cover',
      category: 'MEDICAL',
      total: 200000,
      raised: [60000, 200000, 22500, 105000][seed % 4],
      due: 25,
      desc: 'Annual health insurance and clinic visits.',
    },
    {
      name: 'Books & Study Materials',
      category: 'BOOKS',
      total: 130000,
      raised: [130000, 65000, 30000, 100000][seed % 4],
      due: 40,
      desc: 'Theology and philosophy texts for the semester.',
    },
    {
      name: 'Cassock & Clothing Allowance',
      category: 'CLOTHING',
      total: 90000,
      raised: [45000, 90000, 15000, 75000][seed % 4],
      due: 14,
      desc: 'Liturgical vestments and everyday clothing.',
    },
    {
      name: 'Feeding — Quarterly',
      category: 'FEEDING',
      total: 150000,
      raised: [75000, 150000, 37500, 120000][seed % 4],
      due: -5,
      desc: 'Meals within the formation house.',
    },
  ];
}

async function main() {
  console.log('🌱 Seeding Vocation Sponsorship database…');

  // ─── Platform settings singleton ───
  await prisma.platformSettings.upsert({
    where: { id: 'singleton' },
    update: {},
    create: { id: 'singleton' },
  });

  // ─── Admin (only with your own password) ───
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? '';
  if (adminEmail && adminPassword.length >= 12) {
    await prisma.user.upsert({
      where: { email: adminEmail },
      update: {},
      create: {
        email: adminEmail,
        passwordHash: await bcrypt.hash(adminPassword, 12),
        role: 'ADMIN',
        isVerified: true,
        isApproved: true,
      },
    });
    console.log(`  ✔ Admin account: ${adminEmail}`);
  } else {
    console.log('  – No admin created (set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD)');
  }

  // Running it twice must not double the bills and gifts.
  if (await prisma.user.findUnique({ where: { email: 'onyeka.a@example.com' } })) {
    console.log('Demo data is already there. Nothing else added.');
    return;
  }

  // ─── Sponsor demo account ───
  const sponsorHash = await bcrypt.hash('Sponsor!Demo123', 12);
  const sponsorUser = await prisma.user.upsert({
    where: { email: 'onyeka.a@example.com' },
    update: {},
    create: {
      email: 'onyeka.a@example.com',
      passwordHash: sponsorHash,
      role: 'SPONSOR',
      isVerified: true,
      isApproved: true,
      sponsorProfile: {
        create: {
          fullName: 'Mrs. Onyeka Adeleke',
          country: 'Nigeria',
          currency: 'NGN',
          anonymousByDefault: false,
        },
      },
    },
    include: { sponsorProfile: true },
  });
  const sponsorProfile = sponsorUser.sponsorProfile!;
  console.log('  ✔ Sponsor demo: onyeka.a@example.com / Sponsor!Demo123');

  // ─── Students + bills + contributions ───
  const studentPassword = await bcrypt.hash('Student!Demo123', 12);
  const createdStudents: { id: string; bills: { id: string; name: string; raised: number }[] }[] =
    [];

  for (let i = 0; i < NAMES.length; i++) {
    const name = NAMES[i];
    const email = `${slugify(name)}@example.com`;
    const isPending = i === 9;

    const defs = billDefs(i);
    const totalNeeded = defs.reduce((sum, d) => sum + d.total, 0);
    const totalRaised = defs.reduce((sum, d) => sum + d.raised, 0);

    const user = await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        email,
        passwordHash: studentPassword,
        role: 'RELIGIOUS',
        isVerified: true,
        isApproved: !isPending,
        religiousProfile: {
          create: {
            slug: slugify(name),
            fullName: name,
            photoUrl: PHOTOS[i],
            biography: BIOS[i % BIOS.length],
            formationStage: STAGES[i % 3],
            congregationName: CONGREGATIONS[i % CONGREGATIONS.length],
            schoolName: SCHOOLS[i % SCHOOLS.length],
            country: ['Nigeria', 'Ghana', 'Kenya', 'Uganda'][i % 4],
            location: ['Enugu, Nigeria', 'Accra, Ghana', 'Nairobi, Kenya', 'Kampala, Uganda'][i % 4],
            phoneNumber: '+234 800 000 0000',
            dateOfBirth: new Date('1999-04-12'),
            gender: i % 2 === 0 ? 'Male' : 'Female',
            yearOfFormation: (i % 4) + 1,
            expectedYear: 2027 + (i % 3),
            verificationState: isPending ? 'PENDING' : 'VERIFIED',
            totalNeededCents: cents(totalNeeded),
            totalRaisedCents: cents(totalRaised),
            sponsorCount: 1,
            profileCompletion: [100, 85, 100, 70, 90, 100, 60, 95, 100, 45][i],
          },
        },
      },
      include: { religiousProfile: true },
    });
    const profile = user.religiousProfile!;

    const billRecords: { id: string; name: string; raised: number }[] = [];
    for (const d of defs) {
      const percent = Math.round((d.raised / d.total) * 100);
      const overdue = d.due < 0;
      const status =
        percent >= 100 ? 'FUNDED' : overdue ? 'OVERDUE' : 'ACTIVE';
      const bill = await prisma.bill.create({
        data: {
          religiousId: profile.id,
          name: d.name,
          category: d.category,
          totalCents: cents(d.total),
          raisedCents: cents(d.raised),
          dueDate: daysFromNow(d.due),
          status,
          description: d.desc,
        },
      });
      billRecords.push({ id: bill.id, name: d.name, raised: d.raised });

      // A couple of illustrative confirmed contributions per funded bill.
      if (d.raised > 0) {
        const first = Math.round(d.raised * 0.6);
        const second = d.raised - first;
        for (const [idx, amt, anon] of [
          [0, first, i % 2 === 0],
          [1, second, i % 2 === 1],
        ] as [number, number, boolean][]) {
          if (amt <= 0) continue;
          await prisma.payment.create({
            data: {
              sponsorId: sponsorProfile.id,
              religiousId: profile.id,
              chargeCents: cents(amt),
              fxRate: 1,
              amountCents: cents(amt),
              // Demo gifts have no fee, so the bill totals above stay exact.
              feePercent: 0,
              feeCents: 0,
              netAmountCents: cents(amt),
              currency: 'NGN',
              isAnonymous: anon,
              status: 'CONFIRMED',
              gateway: 'PAYSTACK',
              gatewayTxId: `SEED-TXN-${i}-${d.category}-${idx}`,
              confirmedAt: daysFromNow(-15 * (idx + 1) - i),
              splits: {
                create: [
                  {
                    billId: bill.id,
                    amountCents: cents(amt),
                    netAmountCents: cents(amt),
                  },
                ],
              },
            },
          });
        }
      }
    }
    createdStudents.push({ id: profile.id, bills: billRecords });
  }
  console.log(`  ✔ ${NAMES.length} students with bills + contributions`);

  // ─── Recurring sponsorships ───
  const recurringDefs = [
    { studentIdx: 0, amount: 20000, billName: 'School Fees', active: true, next: 12 },
    { studentIdx: 2, amount: 15000, billName: 'Feeding — Quarterly', active: true, next: 16 },
    { studentIdx: 4, amount: 10000, billName: 'Books & Study Materials', active: false, next: 20 },
  ];
  for (const r of recurringDefs) {
    const student = createdStudents[r.studentIdx];
    const bill = student.bills.find((b) => b.name === r.billName) ?? student.bills[0];
    await prisma.sponsorship.create({
      data: {
        sponsorId: sponsorProfile.id,
        religiousId: student.id,
        billId: bill.id,
        chargeCents: cents(r.amount),
        amountCents: cents(r.amount),
        currency: 'NGN',
        gatewayCustomer: 'sim_customer',
        gatewayCard: 'sim_card',
        status: r.active ? 'ACTIVE' : 'PAUSED',
        gateway: 'PAYSTACK',
        nextChargeDate: daysFromNow(r.next),
      },
    });
  }
  console.log(`  ✔ ${recurringDefs.length} recurring sponsorships`);

  // ─── Thank-you messages ───
  const firstStudent = createdStudents[0];
  await prisma.message.create({
    data: {
      studentId: firstStudent.id,
      sponsorId: sponsorProfile.id,
      anonymousDonor: false,
      subject: 'Thank you for funding my school fees',
      body: 'Dear Mrs. Onyeka, words cannot express my gratitude. Your gift toward my school fees means I can continue my studies without interruption this session. I remember you in my daily prayers. May God bless you abundantly.',
      read: false,
      createdAt: daysFromNow(-14),
      replies: {
        create: [
          {
            from: 'SPONSOR',
            body: 'You are most welcome, Brother Emeka. It is my joy to support your vocation. Keep up your studies!',
            createdAt: daysFromNow(-13),
          },
        ],
      },
    },
  });
  await prisma.message.create({
    data: {
      studentId: firstStudent.id,
      sponsorId: sponsorProfile.id,
      anonymousDonor: true,
      subject: 'Gratitude for the medical cover',
      body: 'To my anonymous benefactor — thank you for covering my medical needs. I was able to see the doctor and I am now well. Your kindness, though hidden, is seen by God.',
      read: true,
      createdAt: daysFromNow(-28),
    },
  });
  console.log('  ✔ Thank-you messages');

  // ─── Sample contact inquiry ───
  await prisma.contactInquiry.create({
    data: {
      name: 'Rev. Fr. Anthony',
      email: 'anthony@parish.org',
      phone: '+234 801 234 5678',
      message: 'I would like to learn how our parish can partner with the Vocation Sponsorship.',
      status: 'UNREAD',
    },
  });
  console.log('  ✔ Sample contact inquiry');

  console.log('✅ Seed complete.');
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
