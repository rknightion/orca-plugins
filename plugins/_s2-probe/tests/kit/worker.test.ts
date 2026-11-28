import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from '../../src/worker.ts'

test('adds to the stored total and tells open panels', async () => {
  // The kit does not infer manifest capabilities for a host supplied by the test.
  const host = mockHost({ capabilities: ['storage:own'], storage: { total: 2 } })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('counter.get'), { total: 2 })
  assert.deepEqual(await worker.request('counter.add', { by: 3 }), { total: 5 })
  assert.deepEqual(worker.posts, [{ event: 'counter.changed', payload: { total: 5 } }])
  assert.deepEqual(host.data().storage, { total: 5 })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
