import type { Language } from '../language'
import { JavaCode } from './code'
import { extractJava } from './extract-java'
import { extractMapper } from './extract-mapper'
import { JAVA_FILES } from './files'
import type { JavaFileData, MapperFileData } from './model'
import { Program } from './program'
import { createJavaParser } from './syntax'

type JavaSource = { java: JavaFileData } | { mapper: MapperFileData }

/** Java with Spring, MyBatis and Spring Data. */
export const JAVA: Language<JavaSource> = {
  files: JAVA_FILES,

  async open(wasmDir) {
    const parser = await createJavaParser(wasmDir)
    return {
      read(file, text) {
        if (!JAVA_FILES.code.test(file)) {
          const mapper = text.includes('<mapper') ? extractMapper(file, text) : null
          return mapper && { data: { mapper } }
        }
        const java = extractJava(parser, file, text)
        return { data: { java }, ...(java.syntaxErrorLine === undefined ? {} : { syntaxErrorLine: java.syntaxErrorLine }) }
      },
      close: () => parser.delete(),
    }
  },

  link: (files) =>
    new JavaCode(
      new Program(
        files.flatMap((f) => ('java' in f ? f.java : [])),
        files.flatMap((f) => ('mapper' in f ? f.mapper : [])),
      ),
    ),
}
