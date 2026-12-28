# Development

```
npm ci --ignore-scripts
npm run build                         # bundles to dist/
npm run typecheck && npm run lint && npm test
npm run test:integration              # in a real VS Code; see test/integration/run.mjs
npm run package                       # builds and checks the .vsix
npm run check:clean                   # run before every commit
```

The analysis also runs without VS Code:

```
node dist/cli.cjs serve <folder>      # the map in a browser, on 127.0.0.1
node dist/cli.cjs analyze <folder>    # a summary; --json for everything
node dist/mcp.cjs <folder>            # MCP server over stdio
```

## How the analysis is put together

`src/core` holds what is the same for every language: paths, gaps, records, tables and what a change affects. A language has a folder of its own there, such as `src/core/java`, and only `languages.ts` and `file-rules.ts` may import from it; a test checks that. It provides a `Language` (`language.ts`):

1. `files`: which files it reads, which folders it leaves out, and which files show that a folder holds such a project.
2. `open`: a reader that turns one file into plain data. That data is kept until the file changes.
3. `link`: the `Code` (`code.ts`) that comes out of all files: owners (a class, or the module of a function outside of one) with their functions, the entry points, and what differs between two versions of a file.
4. `Code.connect`: puts the calls on the map. Extend `CallGraph` (`call-graph.ts`), which already knows how records settle a call and which functions nobody calls.

IDs have to survive unrelated edits: `<owner>#<name>(<types of the parameters>)` for a function. `test/helpers/toy.ts` is a complete language in about 150 lines.
