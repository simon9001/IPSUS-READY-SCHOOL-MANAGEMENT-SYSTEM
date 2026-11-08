import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardWidget, ListRow } from '../dashboard.types.js'

// The "needs your attention" widgets are filters over service data: what
// counts as pending, how each row reads, and what tone it gets. The services
// are mocked so each rule can be tested one case at a time.
const services = vi.hoisted(() => ({
  journal: { list: vi.fn() },
  budgets: { list: vi.fn() },
  procurement: { listRequisitions: vi.fn(), listSupplierInvoices: vi.fn() },
  library: { listOverdue: vi.fn() },
  disciplinary: { list: vi.fn() },
  staff: { list: vi.fn() },
  leave: { list: vi.fn() },
  system: { flaggedAccounts: vi.fn(), rbacDrift: vi.fn(), segregationConflicts: vi.fn() },
  periods: { list: vi.fn() },
  computeInventoryBalances: vi.fn(),
}))

vi.mock('../../journal/journal.service.js', () => ({ journalService: services.journal }))
vi.mock('../../budgets/budgets.service.js', () => ({ budgetsService: services.budgets }))
vi.mock('../../procurement/procurement.service.js', () => ({ procurementService: services.procurement }))
vi.mock('../../library/library.service.js', () => ({ libraryService: services.library }))
vi.mock('../../disciplinaryCases/disciplinaryCases.service.js', () => ({ disciplinaryCasesService: services.disciplinary }))
vi.mock('../../staff/staff.service.js', () => ({ staffService: services.staff }))
vi.mock('../../leave/leave.service.js', () => ({ leaveService: services.leave }))
vi.mock('../../system/system.service.js', () => ({ systemService: services.system }))
vi.mock('../../periods/periods.service.js', () => ({ periodsService: services.periods }))
vi.mock('./shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./shared.js')>()),
  computeInventoryBalances: services.computeInventoryBalances,
}))

const { ATTENTION_WIDGETS } = await import('./attention.js')
const { money } = await import('./shared.js')

const AS_OF = '2026-06-15'

async function build(id: string, permissions: string[] = []): Promise<Extract<DashboardWidget, { kind: 'list' }>> {
  const def = ATTENTION_WIDGETS.find((w) => w.id === id)
  if (!def) throw new Error(`No widget ${id}`)
  const widget = await def.build({ asOfDate: AS_OF, permissions })
  if (widget.kind !== 'list') throw new Error(`${id} is not a list widget`)
  return widget
}

const labels = (rows: ListRow[]) => rows.map((r) => r.label)

const noDrift = {
  missingPermissions: [],
  missingRoles: [],
  missingRolePermissions: [],
  orphanRolePermissions: [],
  orphanPermissions: [],
  orphanRoles: [],
}

beforeEach(() => vi.resetAllMocks())

describe('attention widgets', () => {
  it('all sit in the attention section, and are gated on an action permission rather than a view', () => {
    for (const widget of ATTENTION_WIDGETS) {
      expect(widget.section).toBe('attention')
      for (const permission of [widget.requiredPermission].flat()) expect(permission).not.toMatch(/\.view$/)
    }
    expect(new Set(ATTENTION_WIDGETS.map((w) => w.id)).size).toBe(ATTENTION_WIDGETS.length)
  })

  it('journal approvals list only entries pending approval', async () => {
    services.journal.list.mockResolvedValue([
      { entryNo: 'JE-1', description: 'Water', entryDate: '2026-06-01', status: 'pending_approval' },
      { entryNo: 'JE-2', description: 'Draft', entryDate: '2026-06-02', status: 'draft' },
      { entryNo: 'JE-3', description: 'Done', entryDate: '2026-06-03', status: 'posted' },
    ])
    const widget = await build('journal-approvals-pending')
    expect(widget.rows).toEqual([{ label: 'JE-1', sublabel: 'Water', value: '2026-06-01', tone: 'warning' }])
  })

  it('budget approvals list only drafts', async () => {
    services.budgets.list.mockResolvedValue([
      { name: '2027 Budget', fiscalYear: 2027, status: 'draft' },
      { name: '2026 Budget', fiscalYear: 2026, status: 'approved' },
    ])
    expect((await build('budget-approvals-pending')).rows).toEqual([{ label: '2027 Budget', sublabel: 'FY2027', tone: 'warning' }])
  })

  describe('procurement', () => {
    beforeEach(() => {
      services.procurement.listRequisitions.mockResolvedValue([
        { requisitionNo: 'REQ-1', status: 'submitted', requestDate: '2026-06-10' },
        { requisitionNo: 'REQ-2', status: 'approved', requestDate: '2026-06-11' },
      ])
      services.procurement.listSupplierInvoices.mockResolvedValue([
        { invoiceNo: 'SI-1', status: 'pending', amount: '15000.5' },
        { invoiceNo: 'SI-2', status: 'paid', amount: '900' },
      ])
    })

    it('shows a requisition approver only submitted requisitions, and never asks for invoices', async () => {
      const widget = await build('procurement-approvals-pending', ['procurement.requisition.approve'])
      expect(widget.rows).toEqual([{ label: 'REQ-1', sublabel: 'Requisition awaiting approval', value: '2026-06-10', tone: 'warning' }])
      expect(services.procurement.listSupplierInvoices).not.toHaveBeenCalled()
    })

    it('shows a payment approver only pending invoices, with the amount as money', async () => {
      const widget = await build('procurement-approvals-pending', ['procurement.payment.approve'])
      expect(widget.rows).toEqual([{ label: 'SI-1', sublabel: 'Invoice pending payment', value: money(15000.5), tone: 'warning' }])
      expect(services.procurement.listRequisitions).not.toHaveBeenCalled()
    })

    it('shows someone holding both permissions both lists, requisitions first', async () => {
      const widget = await build('procurement-approvals-pending', ['procurement.payment.approve', 'procurement.requisition.approve'])
      expect(labels(widget.rows)).toEqual(['REQ-1', 'SI-1'])
    })
  })

  it('leave approvals name the staff member, falling back to their id', async () => {
    services.staff.list.mockResolvedValue([{ id: 7, fullName: 'Grace Achieng' }])
    services.leave.list.mockResolvedValue([
      { staffId: 7, status: 'pending', startDate: '2026-07-01', endDate: '2026-07-05', daysRequested: 5 },
      { staffId: 99, status: 'pending', startDate: '2026-07-10', endDate: '2026-07-10', daysRequested: 1 },
      { staffId: 7, status: 'approved', startDate: '2026-05-01', endDate: '2026-05-02', daysRequested: 2 },
    ])
    expect((await build('leave-approvals-pending')).rows).toEqual([
      { label: 'Grace Achieng', sublabel: '2026-07-01 to 2026-07-05', value: '5 day(s)', tone: 'warning' },
      { label: 'Staff #99', sublabel: '2026-07-10 to 2026-07-10', value: '1 day(s)', tone: 'warning' },
    ])
  })

  it('disciplinary cases list everything not closed, with a readable status', async () => {
    services.disciplinary.list.mockResolvedValue([
      { id: 1, status: 'hearing_scheduled' },
      { id: 2, status: 'closed' },
      { id: 3, status: 'reported' },
    ])
    expect((await build('disciplinary-cases-open')).rows).toEqual([
      { label: 'Case #1', sublabel: 'hearing scheduled', tone: 'warning' },
      { label: 'Case #3', sublabel: 'reported', tone: 'warning' },
    ])
  })

  it('low stock flags items at or below their reorder level, and skips items without one', async () => {
    services.computeInventoryBalances.mockResolvedValue({
      items: [
        { id: 1, name: 'Maize', itemCode: 'MZ', reorderLevel: '10' },
        { id: 2, name: 'Beans', itemCode: 'BN', reorderLevel: '10' },
        { id: 3, name: 'Rice', itemCode: 'RC', reorderLevel: '10' },
        { id: 4, name: 'Chalk', itemCode: 'CH', reorderLevel: null },
        { id: 5, name: 'Salt', itemCode: 'SL', reorderLevel: '2' },
      ],
      // Rice is exactly at its level; Salt has no movements at all, so a balance of 0.
      balanceByItem: new Map([
        [1, 4],
        [2, 11],
        [3, 10],
        [4, 0],
      ]),
    })
    const widget = await build('inventory-low-stock')
    expect(widget.rows).toEqual([
      { label: 'Maize', sublabel: 'MZ — reorder level 10', value: '4', tone: 'danger' },
      { label: 'Rice', sublabel: 'RC — reorder level 10', value: '10', tone: 'danger' },
      { label: 'Salt', sublabel: 'SL — reorder level 2', value: '0', tone: 'danger' },
    ])
  })

  it('overdue library books are asked for as of the dashboard date', async () => {
    services.library.listOverdue.mockResolvedValue([{ id: 12, dueDate: '2026-06-01' }])
    expect((await build('library-overdue')).rows).toEqual([{ label: 'Borrowing #12', sublabel: 'Due 2026-06-01', tone: 'warning' }])
    expect(services.library.listOverdue).toHaveBeenCalledWith(AS_OF)
  })

  it('flagged accounts mark lockouts as danger and everything else as a warning', async () => {
    services.system.flaggedAccounts.mockResolvedValue([
      { fullName: 'A Locked', email: 'a@school.local', reason: 'Locked out', detail: 'until 14:00' },
      { fullName: 'B Roleless', email: 'b@school.local', reason: 'No role assigned', detail: null },
    ])
    expect((await build('accounts-needing-attention')).rows).toEqual([
      { label: 'A Locked', sublabel: 'Locked out — until 14:00', value: 'a@school.local', tone: 'danger' },
      { label: 'B Roleless', sublabel: 'No role assigned', value: 'b@school.local', tone: 'warning' },
    ])
  })

  describe('RBAC drift', () => {
    it('is empty when the database matches rbac.ts', async () => {
      services.system.rbacDrift.mockResolvedValue(noDrift)
      const widget = await build('rbac-drift')
      expect(widget.rows).toEqual([])
      expect(widget.emptyText).toBe('Database matches rbac.ts.')
    })

    it('reports each kind of drift with its count, listing at most four codes', async () => {
      services.system.rbacDrift.mockResolvedValue({
        missingPermissions: ['p.a', 'p.b', 'p.c', 'p.d', 'p.e'],
        missingRoles: ['bursar'],
        missingRolePermissions: [{}, {}],
        orphanRolePermissions: [{}],
        orphanPermissions: ['old.perm'],
        orphanRoles: ['old_role'],
      })
      const rows = (await build('rbac-drift')).rows
      expect(rows.map((r) => [r.label, r.tone])).toEqual([
        ['5 permission(s) not in the database', 'danger'],
        ['1 role(s) not in the database', 'danger'],
        ['2 role grant(s) not applied', 'warning'],
        ['1 grant(s) the database still makes but rbac.ts does not', 'danger'],
        ['1 permission(s) no longer in rbac.ts', 'warning'],
        ['1 role(s) no longer in rbac.ts', 'warning'],
      ])
      expect(rows[0].sublabel).toBe('p.a, p.b, p.c, p.d')
      expect(rows[2].sublabel).toBe('Run pnpm db:sync-rbac to apply them')
    })

    it('reports only the kinds that are present', async () => {
      services.system.rbacDrift.mockResolvedValue({ ...noDrift, orphanRoles: ['old_role'] })
      expect(labels((await build('rbac-drift')).rows)).toEqual(['1 role(s) no longer in rbac.ts'])
    })
  })

  it('segregation conflicts are all danger', async () => {
    services.system.segregationConflicts.mockResolvedValue([
      { fullName: 'C Both', email: 'c@school.local', rule: 'Raise and approve journals' },
    ])
    expect((await build('segregation-conflicts')).rows).toEqual([
      { label: 'C Both', sublabel: 'Raise and approve journals', value: 'c@school.local', tone: 'danger' },
    ])
  })

  it('periods needing close are open periods that ended before the dashboard date', async () => {
    services.periods.list.mockResolvedValue([
      { name: 'Term 1', status: 'open', endDate: '2026-04-05' },
      { name: 'Term 2', status: 'open', endDate: AS_OF },
      { name: 'Term 0', status: 'closed', endDate: '2025-12-01' },
      { name: 'Term 3', status: 'open', endDate: '2026-11-20' },
    ])
    expect((await build('periods-needing-close')).rows).toEqual([
      { label: 'Term 1', sublabel: 'Ended 2026-04-05 — still open to postings', value: '71 days ago', tone: 'warning' },
    ])
  })

  it('every widget shows its empty text when there is nothing to act on', async () => {
    for (const fn of [
      services.journal.list,
      services.budgets.list,
      services.procurement.listRequisitions,
      services.procurement.listSupplierInvoices,
      services.library.listOverdue,
      services.disciplinary.list,
      services.staff.list,
      services.leave.list,
      services.system.flaggedAccounts,
      services.system.segregationConflicts,
      services.periods.list,
    ]) {
      fn.mockResolvedValue([])
    }
    services.system.rbacDrift.mockResolvedValue(noDrift)
    services.computeInventoryBalances.mockResolvedValue({ items: [], balanceByItem: new Map() })

    const everything = ATTENTION_WIDGETS.flatMap((w) => [w.requiredPermission].flat())
    for (const { id } of ATTENTION_WIDGETS) {
      const widget = await build(id, everything)
      expect(widget.rows, id).toEqual([])
      expect(widget.emptyText, id).not.toBe('')
    }
  })
})
