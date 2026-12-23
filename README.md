# CELLAXON Code Map

Maps a Java Spring backend. For each API endpoint it shows the path through controller, service, and
MyBatis mapper or Spring Data repository, down to the file that holds the SQL statement, entity, or DTO.
Click a node to open the code. Coding agents can query the same map through an MCP server.

한국어: 화면과 명령은 VS Code 언어 설정에 따라 한국어로 나옵니다.

Status: preview.

## Use

Open a folder with a Maven or Gradle project. The project is analysed in the background; when Spring
controllers are found, the status bar shows how many endpoints there are. Click it to open the map.

| Command | |
|---|---|
| **Code Map: Open Map** | All endpoints and their paths |
| **Code Map: Show the Path of This Method** | From a controller method in the editor to its path |
| **Code Map: Show APIs That Pass Through This Method** | What a change to this method can affect |
| **Code Map: Analyse Again** | Reads every file again; normally changes are picked up within seconds |

The map is computed from source, without building the project, so it can be incomplete. It says where:
calls it is not sure about are dashed, and **gaps** lists what it could not follow.

What it follows: Spring MVC and WebFlux annotations, injected beans and their implementations, MyBatis
XML and annotations, Spring Data repositories, `JdbcTemplate`. What it does not see on its own: functional
routes, schedulers, filters, message listeners, aspects. An agent or you can add those through the MCP server;
they are stored in `.codemap/links.json` in your project with the line they are based on.

Commit `.codemap/links.json`. The whole team then sees the same map, and additions made by an agent are reviewed
in a pull request like any other change. The file holds class and method names, notes, and the line of code each link is based on.

| Setting | |
|---|---|
| `codemap.openWith` | `vscode` (default) or `idea` |
| `codemap.ideaPath` | Full path of the IntelliJ IDEA executable, for `idea` |

## Coding agents

In VS Code 1.101 or later the MCP server is registered by the extension; nothing to set up. Tools:
`list_endpoints`, `trace_endpoint`, `find_usages`, `list_gaps`, `add_entry_point`, `add_link`, `remove_annotation`.

Other agents need Node.js 22 or later and the path of `dist/mcp.cjs`, either from a build of this repository or
from the installed extension's folder (that path changes with every update). For example, for Claude Code:

```
claude mcp add code-map -- node <path>/dist/mcp.cjs <project folder>
```

## Privacy

The extension makes no network requests and sends nothing anywhere. It notes on your computer when you open a
file from the map, look up a method, or confirm a record: time, action, and a short hash that stands for the project. No names or
paths. The file is `usage.jsonl` in the extension's global storage folder; you can delete it at any time.

In a folder you do not trust, the map works, but the MCP server is not offered and no other editor is started.

## Development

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
