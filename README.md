# CELLAXON Code Map

A VS Code extension that maps a Java Spring backend: for each API endpoint it shows the path through
controller, service, and MyBatis mapper or Spring Data repository, down to the file that holds the SQL
statement, entity, or DTO. Click a node to open the code. The same map is available to coding agents
through an MCP server.

Status: early development. Not yet published.

## Development

```
npm ci --ignore-scripts
npm run build                         # bundles to dist/
npm run typecheck && npm run lint && npm test
npm run check:clean                   # run before every commit
```

The analysis also runs without VS Code:

```
node dist/cli.cjs serve <folder>      # the map in a browser, on 127.0.0.1
node dist/cli.cjs analyze <folder>    # a summary; --json for everything
node dist/mcp.cjs <folder>            # MCP server over stdio
```

## Privacy

The extension makes no network requests and does not send code anywhere.
