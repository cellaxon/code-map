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
