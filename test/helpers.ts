/* eslint-disable @typescript-eslint/no-explicit-any */
import { User, UserRole } from '@prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';

export function clearBillingEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (/^(COST_|FREE_DAILY_|PREMIUM_)/.test(key) || key === 'ADMIN_TELEGRAM_IDS') delete process.env[key];
  }
}

export function makeUser(patch: Partial<User> = {}): User {
  return {
    id: 'u1',
    telegramId: 1n,
    username: 'user',
    firstName: 'User',
    role: UserRole.FREE,
    credits: 0,
    premiumUntil: null,
    premiumPaidDailyCap: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  };
}

/** Замена базы в памяти: один пользователь, журнал кредитов и счётчик генераций. */
export function fakePrisma(options: { user?: User; used?: number } = {}) {
  let user = options.user;
  const ledger: any[] = [];
  const client: any = {
    user: {
      findUnique: async () => user ?? null,
      findUniqueOrThrow: async () => {
        if (!user) throw new Error('not found');
        return user;
      },
      create: async ({ data }: any) => (user = makeUser(data)),
      update: async ({ data }: any) => {
        const next: any = { ...user };
        for (const [key, value] of Object.entries<any>(data)) {
          if (value?.increment !== undefined) next[key] += value.increment;
          else if (value?.decrement !== undefined) next[key] -= value.decrement;
          else next[key] = value;
        }
        return (user = next);
      },
    },
    creditLedger: {
      create: async ({ data }: any) => ledger.push(data),
      findUnique: async ({ where }: any) => ledger.find((row) => row.externalId === where.externalId) ?? null,
    },
    generation: { count: async () => options.used ?? 0 },
  };
  client.$transaction = async (work: (tx: any) => unknown) => work(client);
  return { prisma: client as PrismaService, ledger, user: () => user as User };
}
