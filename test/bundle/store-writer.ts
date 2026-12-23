import { workerData } from 'node:worker_threads'
import { newRecordId, updateRecords } from '../../src/core/records'

const { root, count, name } = workerData as { root: string; count: number; name: string }
for (let i = 0; i < count; i++) {
  updateRecords(root, (entries) => [
    ...entries,
    { id: newRecordId(), type: 'link', from: `${name}${i}`, to: 'x', file: 'f', line: 1, snippet: '', hash: '', note: '', addedBy: 'agent', addedAt: '2026-01-01' },
  ])
}
