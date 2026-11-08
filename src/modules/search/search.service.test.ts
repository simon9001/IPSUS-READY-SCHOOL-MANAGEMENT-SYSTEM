import { beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '../../db/client.js'
import {
  admissions,
  assetCategories,
  assets,
  budgets,
  classes,
  feeInvoices,
  feePayments,
  inventoryItems,
  journalEntries,
  purchaseOrders,
  purchaseRequisitions,
  students,
  subjects,
  suppliers,
  teachers,
} from '../../db/schema/index.js'
import { ledgerRefs, seedDatabase, userWithPermissions } from '../../test/harness.js'
import { searchService, type SearchResultItem } from './search.service.js'

// Real SQL against the in-process Postgres: the point is that each category's
// query matches the columns it claims to, which a mocked db can't show.
vi.mock('../../db/client.js', () => import('../../test/db.js'))

const ALL = [
  'ledger.journal.view',
  'fees.view',
  'budget.view',
  'procurement.view',
  'students.view',
  'admissions.view',
  'teachers.view',
  'subjects.view',
  'assets.view',
  'inventory.view',
]

let userId: number
const search = (q: string, permissions = ALL) => searchService.search(q, { id: userId, permissions })
const titles = (results: SearchResultItem[]) => results.map((r) => r.title)
const kes = (n: number) => `KES ${n.toLocaleString()}`

beforeAll(async () => {
  await seedDatabase()
  const refs = await ledgerRefs()
  userId = (await userWithPermissions()).id

  const [form1] = await db.insert(classes).values({ name: 'Search Form 1', level: 1 }).returning()
  const [student] = await db
    .insert(students)
    .values({
      admissionNo: 'ADM-4410',
      firstName: 'Zawadi',
      lastName: 'Otieno',
      classId: form1.id,
      admissionDate: '2026-01-06',
      nemisUpi: 'UPI-ZX81',
    })
    .returning()
  // Six more matches than the student query's limit of five.
  for (let i = 1; i <= 6; i++) {
    await db
      .insert(students)
      .values({ admissionNo: `LIM-${i}`, firstName: 'Limitless', lastName: `Pupil ${i}`, classId: form1.id, admissionDate: '2026-01-06' })
  }

  const [entry] = await db
    .insert(journalEntries)
    .values({
      entryNo: 'JE-2026-9001',
      periodId: refs.period(1),
      entryDate: '2026-02-01',
      description: 'Quagga water bill accrual',
      sourceModule: 'manual',
      sourceReference: 'KPLC-77',
      createdBy: userId,
    })
    .returning()
  await db.insert(feeInvoices).values({
    invoiceNo: 'INV-QX-01',
    studentId: student.id,
    periodId: refs.period(1),
    invoiceDate: '2026-01-10',
    totalAmount: '12500',
  })
  await db.insert(feePayments).values({
    receiptNo: 'RCT-QX-02',
    studentId: student.id,
    paymentDate: '2026-01-12',
    amount: '4000',
    paymentMethod: 'mpesa',
    referenceNo: 'MPESA-QX99',
    receivedBy: userId,
  })
  await db.insert(budgets).values({ fiscalYear: 2031, name: 'Quokka Annual Budget', createdBy: userId })
  await db.insert(purchaseRequisitions).values({ requisitionNo: 'REQ-QK-1', requestedBy: userId, requestDate: '2026-02-01' })
  const [supplier] = await db.insert(suppliers).values({ name: 'Quokka Stationers', kraPin: 'P051QK' }).returning()
  await db.insert(purchaseOrders).values({ lpoNo: 'LPO-QK-1', supplierId: supplier.id, orderDate: '2026-02-03', totalAmount: '8800' })
  await db.insert(admissions).values({
    applicationNo: 'APP-ZW-1',
    admissionType: 'transfer',
    firstName: 'Zawadi',
    lastName: 'Njeri',
    targetClassId: form1.id,
    recordedBy: userId,
  })
  await db.insert(teachers).values({ staffNo: 'TS-ZW-1', fullName: 'Zawadi Mwangi' })
  await db.insert(subjects).values({ code: 'ZOO', name: 'Zoology' })
  const [category] = await db
    .insert(assetCategories)
    .values({
      name: 'Search Vehicles',
      defaultUsefulLifeYears: 5,
      assetAccountId: refs.account('1500'),
      depreciationExpenseAccountId: refs.account('5700'),
      accumulatedDepreciationAccountId: refs.account('1510'),
    })
    .returning()
  await db.insert(assets).values({
    assetTag: 'BUS-ZW',
    categoryId: category.id,
    name: 'Zawadi school bus',
    acquisitionDate: '2026-01-15',
    acquisitionCost: '3000000',
    fundId: refs.fund('FUND-DEV'),
  })
  await db.insert(inventoryItems).values({ itemCode: 'ZINC-1', name: 'Zinc sheets', unit: 'sheet' })

  expect(entry.id).toBeGreaterThan(0)
})

describe('searchService.search', () => {
  it('returns nothing for a blank or one-character query', async () => {
    expect(await search('')).toEqual([])
    expect(await search('   ')).toEqual([])
    expect(await search(' Z ')).toEqual([])
  })

  it('trims the query before matching', async () => {
    expect(titles(await search('  ADM-4410  ', ['students.view']))).toEqual(['Zawadi Otieno (ADM-4410)'])
  })

  it('returns nothing to a caller with no search permissions, however broad the query', async () => {
    expect(await search('Zawadi', [])).toEqual([])
  })

  it('matches across every category the caller may see, case-insensitively', async () => {
    const results = await search('zawadi')
    expect(results.map((r) => [r.category, r.title])).toEqual([
      ['students', 'Zawadi Otieno (ADM-4410)'],
      ['admissions', 'Zawadi Njeri (APP-ZW-1)'],
      ['academic', 'Zawadi Mwangi'],
      ['assets', 'Zawadi school bus (BUS-ZW)'],
    ])
  })

  it('leaves out each category whose view permission the caller lacks', async () => {
    const results = await search('zawadi', ['students.view', 'assets.view'])
    expect(results.map((r) => r.category)).toEqual(['students', 'assets'])
  })

  it('caps each query, so a common name cannot flood the results', async () => {
    const results = await search('Limitless', ['students.view'])
    expect(results).toHaveLength(5)
  })

  describe('per category', () => {
    it('journal entries, by number, description or source reference', async () => {
      for (const q of ['JE-2026-9001', 'quagga', 'KPLC-77']) {
        expect(await search(q, ['ledger.journal.view'])).toEqual([
          expect.objectContaining({
            category: 'journal',
            title: 'JE-2026-9001',
            subtitle: 'Quagga water bill accrual • manual',
            status: 'draft',
            path: '/dashboard/finance/journal',
          }),
        ])
      }
    })

    it('fee invoices by number, and receipts by number or payment reference', async () => {
      expect(await search('INV-QX', ['fees.view'])).toEqual([
        expect.objectContaining({
          id: expect.stringMatching(/^inv-\d+$/),
          title: 'INV-QX-01',
          subtitle: `Amount: ${kes(12500)} • open`,
          status: 'open',
        }),
      ])
      for (const q of ['RCT-QX-02', 'MPESA-QX99']) {
        expect(await search(q, ['fees.view'])).toEqual([
          expect.objectContaining({
            id: expect.stringMatching(/^rct-\d+$/),
            title: 'RCT-QX-02',
            subtitle: `Receipt: ${kes(4000)} via mpesa`,
          }),
        ])
      }
    })

    it('budgets by name, or by fiscal year typed as a number', async () => {
      for (const q of ['quokka annual', '2031']) {
        expect(await search(q, ['budget.view'])).toEqual([
          expect.objectContaining({ category: 'budgets', title: 'Budget: Quokka Annual Budget', subtitle: 'FY 2031 • draft' }),
        ])
      }
    })

    it('requisitions, LPOs and suppliers, filling in what was left blank', async () => {
      const results = await search('QK', ['procurement.view'])
      expect(results.map((r) => [r.title, r.subtitle])).toEqual([
        ['REQ-QK-1', 'General Requisition • draft'],
        ['LPO-QK-1', `LPO Amount: ${kes(8800)} • draft`],
        ['Quokka Stationers', 'Supplier • PIN: P051QK • Contact: N/A'],
      ])
    })

    it('students by NEMIS UPI', async () => {
      expect(await search('UPI-ZX81', ['students.view'])).toEqual([
        expect.objectContaining({ title: 'Zawadi Otieno (ADM-4410)', subtitle: 'NEMIS: UPI-ZX81 • day' }),
      ])
    })

    it('admissions carry their type and status', async () => {
      expect(await search('APP-ZW', ['admissions.view'])).toEqual([
        expect.objectContaining({ subtitle: 'Admission: transfer • pending', status: 'pending', path: '/dashboard/admissions' }),
      ])
    })

    it('teachers without a TSC number show as BOM staff, and subjects match by code', async () => {
      expect((await search('TS-ZW-1', ['teachers.view']))[0].subtitle).toBe('Teacher • Staff No: TS-ZW-1 • TSC: BOM')
      expect(titles(await search('zoo', ['subjects.view']))).toEqual(['Zoology (ZOO)'])
    })

    it('assets default to the main campus, and stock items to a general category', async () => {
      expect((await search('BUS-ZW', ['assets.view']))[0].subtitle).toBe('Asset • Location: Main Campus')
      expect(await search('ZINC', ['inventory.view'])).toEqual([
        expect.objectContaining({ category: 'inventory', title: 'Zinc sheets (ZINC-1)', subtitle: 'Stock Item • General' }),
      ])
    })
  })
})
