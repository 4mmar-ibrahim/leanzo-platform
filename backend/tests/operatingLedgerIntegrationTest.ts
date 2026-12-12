import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { AuthenticatedAdminRequest } from '../src/middleware/adminAuthMiddleware.js';
import prisma from '../src/config/prisma.js';
import {
  createOperatingExpenseController, changeOperatingEntryController,
  listOperatingEntriesController, setOperatingDayController,
} from '../src/controllers/operatingLedgerController.js';
import { getDashboardKPIs } from '../src/services/reportsService.js';

async function run() {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert(['127.0.0.1', 'localhost'].includes(db.hostname) && db.searchParams.get('schema') === 'ledger_test',
    'Use an isolated local ledger_test schema.');
  const id = randomUUID();
  const otherId = randomUUID();
  const date = '2026-12-09';
  const otherDate = '2026-12-10';
  const draft = { id, date, amount: 125.25, kind: 'expense', category: 'عمولة' };

  async function request(
    handler: typeof createOperatingExpenseController,
    body: Record<string, unknown>, expected: number,
    options: { id?: string; method?: string; date?: string } = {},
  ) {
    const req = {
      admin: { _id: 'test-admin' }, params: { id: options.id ?? id }, method: options.method ?? 'PATCH',
      query: { date: options.date ?? date }, body,
    } as unknown as AuthenticatedAdminRequest;
    let status = 200;
    let data: any;
    const res = {
      status(code: number) { status = code; return this; },
      json(value: { data: unknown }) { data = value.data; return this; },
    } as unknown as Response;
    await handler(req, res);
    assert.equal(status, expected, handler.name);
    return data;
  }

  async function financials(day = date) {
    return (await getDashboardKPIs({ period: 'custom', startDate: day, endDate: day })).invoiceFinancials;
  }

  const baseline = await financials();
  const otherBaseline = await financials(otherDate);
  await request(createOperatingExpenseController, { ...draft, amount: 2.001 }, 422);
  await request(createOperatingExpenseController, draft, 201);
  await request(createOperatingExpenseController, draft, 201);
  assert.equal((await financials()).expenses, baseline.expenses + 125.25);

  await request(setOperatingDayController, { closed: true }, 200, { id: date });
  const ledger = await request(listOperatingEntriesController, {}, 200);
  assert.deepEqual(ledger.closedDays, [date]);
  await request(createOperatingExpenseController, { ...draft, id: otherId }, 409);
  await request(changeOperatingEntryController, { reversed: true }, 409);
  await request(changeOperatingEntryController, {}, 409, { method: 'DELETE' });
  await request(setOperatingDayController, { closed: false }, 200, { id: date });

  await request(changeOperatingEntryController, { ...draft, kind: 'income', amount: 50.5 }, 200);
  assert.equal((await financials()).expenses, baseline.expenses);
  assert.equal((await financials()).otherIncome, baseline.otherIncome + 50.5);
  await request(changeOperatingEntryController, { reversed: true }, 200);
  assert.equal((await financials()).netAfterExpenses, baseline.netAfterExpenses);
  assert((await request(listOperatingEntriesController, {}, 200)).entries.some((entry: any) => entry.id === id && entry.reversedAt));
  await request(changeOperatingEntryController, { reversed: false }, 200);
  assert.equal((await financials()).netAfterExpenses, baseline.netAfterExpenses + 50.5);

  await request(setOperatingDayController, { closed: true }, 200, { id: otherDate });
  await request(changeOperatingEntryController, { ...draft, date: otherDate }, 409);
  assert.equal((await financials()).otherIncome, baseline.otherIncome + 50.5);
  await request(setOperatingDayController, { closed: false }, 200, { id: otherDate });
  await request(changeOperatingEntryController, { ...draft, date: otherDate }, 200);
  assert.deepEqual(await financials(), baseline);
  assert.equal((await financials(otherDate)).expenses, otherBaseline.expenses + 125.25);
  await request(changeOperatingEntryController, {}, 200, { method: 'DELETE' });
  assert.deepEqual(await financials(otherDate), otherBaseline);
  assert.equal(await prisma.operatingExpense.findUnique({ where: { id } }), null);
  console.log('Operating ledger integration passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
