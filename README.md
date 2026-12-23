# CELLAXON Code Map

A VS Code extension that maps a Java Spring backend: for each API endpoint it shows the path through
controller, service, and MyBatis mapper or Spring Data repository, down to the file that holds the SQL
statement, entity, or DTO. Click a node to open the code. The same map is available to coding agents
through an MCP server.

Status: early development. Not yet published.

## Development

```
node scripts/check-clean.mjs          # run before every commit
```

Build and test commands will be added with the project scaffold.

## Privacy

The extension makes no network requests and does not send code anywhere.
