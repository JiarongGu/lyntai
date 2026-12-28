import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'

const db = new DatabaseSync(workerData)
db.exec('BEGIN IMMEDIATE')
parentPort!.postMessage('locked')
setTimeout(() => {
  db.exec('COMMIT')
  db.close()
}, 8000)
