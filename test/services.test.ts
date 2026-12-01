/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { GenerationMode, GenerationType, UserRole } from '@prisma/client';
import { adminIds, boolEnv, intEnv } from '../src/common/env';
import { DirectorService } from '../src/director/director.service';
import { GenerationService } from '../src/generation/generation.service';
import { UsersService } from '../src/users/users.service';
import { clearBillingEnv, fakePrisma, makeUser } from './helpers';

describe('Переменные окружения', () => {
  it('числа, флаги и список администраторов', () => {
    process.env.T_NUMBER = 'abc';
    assert.equal(intEnv('T_NUMBER', 5), 5);
    process.env.T_FLAG = 'YES';
    assert.equal(boolEnv('T_FLAG'), true);
    assert.equal(boolEnv('T_MISSING', true), true);
    process.env.ADMIN_TELEGRAM_IDS = ' 10, ,20 ';
    assert.deepEqual([...adminIds()], ['10', '20']);
  });
});

describe('Пользователи', () => {
  beforeEach(clearBillingEnv);

  it('новый пользователь бесплатный, администратор определяется по списку', async () => {
    const plain = await new UsersService(fakePrisma().prisma).upsertTelegramUser({ telegramId: 5 });
    assert.equal(plain.role, UserRole.FREE);
    process.env.ADMIN_TELEGRAM_IDS = '5';
    const admin = await new UsersService(fakePrisma().prisma).upsertTelegramUser({ telegramId: 5 });
    assert.equal(admin.role, UserRole.ADMIN);
  });

  it('истёкший Premium снимается, действующий остаётся', async () => {
    const expired = makeUser({ role: UserRole.PREMIUM, premiumUntil: new Date(Date.now() - 1000) });
    const result = await new UsersService(fakePrisma({ user: expired }).prisma).normalizePremium(expired);
    assert.equal(result.role, UserRole.FREE);
    assert.equal(result.premiumUntil, null);
    const active = makeUser({ role: UserRole.PREMIUM, premiumUntil: new Date(Date.now() + 60_000) });
    assert.equal(await new UsersService(fakePrisma({ user: active }).prisma).normalizePremium(active), active);
  });
});

describe('Планировщик без внешней модели', () => {
  const director = new DirectorService();
  beforeEach(() => delete process.env.OPENAI_API_KEY);

  it('картинка по умолчанию, правка при загруженном фото', async () => {
    assert.equal((await director.plan('кот в очках')).kind, 'image');
    assert.equal((await director.plan('сделай фон синим', true)).kind, 'edit');
  });

  it('видео: длительность, формат и разбиение на сцены', async () => {
    const plan = await director.plan('горизонтальный ролик на 12 секунд');
    assert.equal(plan.kind, 'video');
    assert.equal(plan.aspectRatio, '16:9');
    assert.deepEqual(plan.scenes.map((scene) => scene.durationSec), [5, 5, 2]);
  });

  it('длительность ограничена тремя минутами', async () => {
    assert.equal((await director.plan('видео на 10 минут')).durationSec, 180);
  });
});

describe('Постановка в очередь', () => {
  const input = { type: GenerationType.IMAGE, mode: GenerationMode.PREMIUM, prompt: 'кот', telegramChatId: 1 };

  it('если очередь недоступна, списанные кредиты возвращаются', async () => {
    const moves: [string, number][] = [];
    const billing: any = {
      assertCanGenerate: async () => undefined,
      chargeAmount: () => 40,
      charge: async (_user: unknown, amount: number) => moves.push(['charge', amount]),
      refund: async (_id: string, amount: number) => moves.push(['refund', amount]),
    };
    const prisma: any = { generation: { create: async () => ({ id: 'g1' }) } };
    const queue: any = { add: async () => { throw new Error('redis down'); } };
    await assert.rejects(new GenerationService(prisma, billing, queue).create(makeUser(), input), /redis down/);
    assert.deepEqual(moves, [['charge', 40], ['refund', 40]]);
  });
});
