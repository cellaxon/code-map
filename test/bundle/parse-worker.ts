import { parentPort, workerData } from 'node:worker_threads'
import { extractJava } from '../../src/core/java/extract-java'
import { createJavaParser } from '../../src/core/java/syntax'

const { wasmDir, source } = workerData as { wasmDir: string; source: string }
void createJavaParser(wasmDir).then((parser) => parentPort?.postMessage(extractJava(parser, 'A.java', source)))
