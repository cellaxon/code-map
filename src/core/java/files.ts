import type { FileRules } from '../source-files'

/** Folders for what a build writes. Below a source root the same names are ordinary packages: `adapter/out`. */
const BUILD_DIRS = new Set(['target', 'build', 'out', 'dist', 'bin'])
const SOURCE_ROOT = /(?:^|\/)src\/[^/]+\/(?:java|resources)\//
/** Test source sets: test, integrationTest, testFixtures... */
const TEST_SOURCES = /(?:^|\/)src\/[^/]*test[^/]*\//i

export const JAVA_FILES: FileRules = {
  sources: /\.(?:java|xml)$/,
  code: /\.java$/,
  editorLanguage: 'java',
  projectFiles: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
  isSkipped: (folder) => (BUILD_DIRS.has(folder.slice(folder.lastIndexOf('/') + 1)) && !SOURCE_ROOT.test(folder)) || TEST_SOURCES.test(`${folder}/`),
}
