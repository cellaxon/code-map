# CELLAXON Code Map

Maps a Java Spring backend. For each API endpoint it shows the path through controller, service, and
MyBatis mapper or Spring Data repository, down to the file that holds the SQL statement, entity, or DTO.
Click a node to open the code. Coding agents can query the same map through an MCP server.

한국어: 화면과 명령은 VS Code 언어 설정에 따라 한국어로 나옵니다.

Status: preview.

## Use

Open a folder with a Maven or Gradle project and pick **Code Map** in the activity bar. The project is analysed
in the background. The side bar lists every API; pick one and its path opens in a tab. To see the list and the
explorer at the same time, drag the list to the secondary side bar.

| Where | |
|---|---|
| Search box | Finds APIs, and also classes, mappers and SQL with the APIs that use them |
| **Gaps** tab | What the analysis could not follow, and a button to have an agent fill it in |
| Method above the list | Follows the cursor in a Java file; click it to see its path or the APIs that pass through it |
| **Show in Code Map** in the editor's context menu | The same for the method you right-click |
| Buttons in the title of the side bar | Analyse again (normally changes are picked up within seconds), settings, help |
| Buttons above the details in the map | Move the details to the right or the bottom, or close them |

The map is computed from source, without building the project, so it can be incomplete. It says where:
calls it is not sure about are dashed, and **gaps** lists what it could not follow.

What it follows: Spring MVC and WebFlux annotations, injected beans and their implementations, MyBatis
XML and annotations, Spring Data repositories, `JdbcTemplate`. What it does not see on its own: functional
routes, schedulers, filters, message listeners, aspects. An agent or you can add those through the MCP server;
they are stored in `.codemap/links.json` in your project with the line they are based on.

Commit `.codemap/links.json`. The whole team then sees the same map, and additions made by an agent are reviewed
in a pull request like any other change. The file holds class and method names, notes, and the line of code each link is based on.

The settings page in the side bar shows the full path of the file and the Git repository that tracks it: the one of the
folder you opened, which for a workspace with submodules is the outer repository.

| Setting | |
|---|---|
| `codemap.openWith` | `vscode` (default) or `idea` |
| `codemap.ideaPath` | Full path of the IntelliJ IDEA executable, for `idea` |

## Coding agents

**Fill in with an agent** in the Gaps tab starts Claude Code in a terminal, already connected to the map, or opens the
chat of VS Code, or copies the instructions for another agent. What the agent adds is marked until you confirm it.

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
