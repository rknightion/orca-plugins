import type { OrcaWorkerApi } from 'orca/worker'

const TOTAL = 'total'

async function storedTotal(orca: OrcaWorkerApi): Promise<number> {
  const value = await orca.storage.get(TOTAL)
  return typeof value === 'number' ? value : 0
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('counter.get', async () => ({ total: await storedTotal(orca) }))
  orca.panels.handle('counter.add', async ({ by }) => {
    const total = (await storedTotal(orca)) + by
    await orca.storage.set(TOTAL, total)
    orca.panels.post('counter.changed', { total })
    return { total }
  })
}
