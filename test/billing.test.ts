import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { GenerationMode, GenerationType, User, UserRole } from '@prisma/client';
import { BillingService } from '../src/billing/billing.service';
import { clearBillingEnv, fakePrisma, makeUser } from './helpers';

const { IMAGE, VIDEO, LONG_VIDEO } = GenerationType;
const { FREE, PREMIUM, CINEMA } = GenerationMode;

describe('Стоимость генерации', () => {
  const billing = new BillingService(fakePrisma().prisma);
  beforeEach(clearBillingEnv);

  it('бесплатный режим ничего не стоит', () => {
    assert.equal(billing.estimateCredits(VIDEO, FREE, 60), 0);
  });

  it('картинка стоит фиксированно и берёт цену из окружения', () => {
    assert.equal(billing.estimateCredits(IMAGE, PREMIUM), 40);
    process.env.COST_IMAGE_PREMIUM = '7';
    assert.equal(billing.estimateCredits(IMAGE, PREMIUM), 7);
  });

  it('видео тарифицируется блоками по 5 секунд с округлением вверх', () => {
    assert.equal(billing.estimateCredits(VIDEO, PREMIUM, 0), 220);
    assert.equal(billing.estimateCredits(VIDEO, PREMIUM, 5), 220);
    assert.equal(billing.estimateCredits(VIDEO, PREMIUM, 6), 440);
  });

  it('длинное видео дороже на сборку, кинорежим в полтора раза', () => {
    assert.equal(billing.estimateCredits(LONG_VIDEO, PREMIUM, 10), 460);
    assert.equal(billing.estimateCredits(LONG_VIDEO, CINEMA, 10), 690);
  });

  it('администратор и спонсируемый Premium не платят', () => {
    assert.equal(billing.chargeAmount(makeUser({ role: UserRole.ADMIN }), VIDEO, PREMIUM, 5), 0);
    assert.equal(billing.chargeAmount(makeUser({ role: UserRole.PREMIUM }), VIDEO, PREMIUM, 5), 0);
    process.env.PREMIUM_SPONSORED = 'false';
    assert.equal(billing.chargeAmount(makeUser({ role: UserRole.PREMIUM }), VIDEO, PREMIUM, 5), 220);
  });
});

describe('Лимиты', () => {
  beforeEach(clearBillingEnv);
  const check = (used: number, user: User, type: GenerationType, mode: GenerationMode) =>
    new BillingService(fakePrisma({ user, used }).prisma).assertCanGenerate(user, type, mode, 5);

  it('дневной лимит бесплатных картинок и видео', async () => {
    await check(9, makeUser(), IMAGE, FREE);
    await assert.rejects(check(10, makeUser(), IMAGE, FREE), /лимит бесплатного режима/);
    await check(2, makeUser(), VIDEO, FREE);
    await assert.rejects(check(3, makeUser(), VIDEO, FREE), /лимит бесплатного режима/);
  });

  it('дневной лимит Premium берётся из настроек пользователя', async () => {
    const user = makeUser({ role: UserRole.PREMIUM, premiumPaidDailyCap: 2 });
    await check(1, user, IMAGE, PREMIUM);
    await assert.rejects(check(2, user, IMAGE, PREMIUM), /лимит Premium/);
  });

  it('без кредитов платная генерация запрещена', async () => {
    await assert.rejects(check(0, makeUser({ credits: 39 }), IMAGE, PREMIUM), /Недостаточно кредитов/);
    await check(0, makeUser({ credits: 40 }), IMAGE, PREMIUM);
  });
});

describe('Движение кредитов', () => {
  beforeEach(clearBillingEnv);

  it('списание уменьшает баланс и пишет журнал', async () => {
    const db = fakePrisma({ user: makeUser({ credits: 100 }) });
    await new BillingService(db.prisma).charge(db.user(), 40, 'тест');
    assert.equal(db.user().credits, 60);
    assert.deepEqual(db.ledger.map((row) => [row.type, row.delta, row.balance]), [['GENERATION', -40, 60]]);
  });

  it('списать больше баланса нельзя', async () => {
    const db = fakePrisma({ user: makeUser({ credits: 10 }) });
    await assert.rejects(new BillingService(db.prisma).charge(db.user(), 40, 'тест'), /Недостаточно кредитов/);
    assert.equal(db.user().credits, 10);
    assert.equal(db.ledger.length, 0);
  });

  it('возврат восстанавливает баланс, а администратору не начисляется', async () => {
    const db = fakePrisma({ user: makeUser({ credits: 5 }) });
    await new BillingService(db.prisma).refund('u1', 40, 'тест');
    assert.equal(db.user().credits, 45);
    const admin = fakePrisma({ user: makeUser({ role: UserRole.ADMIN, credits: 5 }) });
    await new BillingService(admin.prisma).refund('u1', 40, 'тест');
    assert.equal(admin.user().credits, 5);
  });

  it('повторное уведомление об оплате не начисляет кредиты дважды', async () => {
    const db = fakePrisma({ user: makeUser() });
    const billing = new BillingService(db.prisma);
    await billing.addPurchase('u1', 100, 'payment-1', 'покупка');
    await billing.addPurchase('u1', 100, 'payment-1', 'покупка');
    assert.equal(db.user().credits, 100);
    assert.equal(db.ledger.length, 1);
  });
});
