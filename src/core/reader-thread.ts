// Reads some of the files of a project for another thread. Built as a file of its own.
import { parentPort, workerData } from 'node:worker_threads'
import { LANGUAGES } from './languages'
import { readHere, type ExtractedFile, type ReaderData, type ReaderMessage } from './read-files'
import type { SourceFile } from './source-files'

const post = (m: ReaderMessage): void => parentPort?.postMessage(m)

parentPort?.on('message', async (files: SourceFile[]) => {
  const read: [string, ExtractedFile][] = []
  for await (const f of readHere(files, workerData as ReaderData, LANGUAGES, (at) => post({ at }))) read.push(f)
  post({ read })
})
