# CELLAXON Code Map

Pick an API of your Java Spring or Rust axum project and see the code it runs through, from the controller or handler to the SQL.

![The path of an order API from the controller through services and MyBatis mappers to its SQL statements, in VS Code](https://cellaxon.com/assets/products/code-map/overview-en.png)

**[Help with screenshots](https://cellaxon.com/products/code-map/)** · **[한국어 도움말](https://cellaxon.com/ko/products/code-map/)**

> This is a preview. Automated tests run in VS Code on Windows, macOS and Linux. We have used it by hand only on Windows.
> WSL, Remote SSH and Dev Containers haven't been tested yet.
> Virtual workspaces such as `vscode.dev` aren't supported.

## What you can do

- **Follow an API to its data.** See the controller or handler, services, MyBatis mappers, Spring Data repositories, queries of QueryDSL, SQLx, Diesel or SeaORM, and the SQL, entities and DTOs behind each endpoint. Click any step to open its code, or a statement to read its SQL.
- **See where it leaves your application.** Requests to other services and messages are at the end of a path, with their address or topic. When the listener or the controller is in the same project, the path goes on there.
- **See what runs without a request.** Scheduled jobs, message listeners, filters, middleware, interceptors and code that runs at the start are in the same list.
- **See what your changes affect.** The Changes tab lists the APIs that run through code you have changed, before you commit or for a whole branch.
- **Check before you change.** Pick a mapper, a query or the method at the cursor to see which APIs, jobs and listeners use it.
- **Find the APIs of a table.** Search for a table to see which APIs write it, which only read it, and the SQL they use.
- **Find your way on a large path.** Fold what you don't need, move around on the minimap, and search for a method or a table on the path.
- **Fill in what analysis can't see.** Have a coding agent add aspects and uncertain calls. You check the evidence and confirm.
- **Put a path into a pull request.** Copy it as a Mermaid diagram, which GitHub and GitLab draw.
- **Share it with your team.** Additions are kept in one file that you commit with your code.
- **Let agents query the map.** Coding agents can look up the same paths through the included MCP server.

The interface is in English and Korean and follows the display language of VS Code.

## Get started

You need VS Code 1.101 or later and a folder with a Maven, Gradle or Cargo project. You don't have to build the project.

1. Install **CELLAXON Code Map** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cellaxon.cellaxon-code-map) or [Open VSX](https://open-vsx.org/extension/cellaxon/cellaxon-code-map).
2. Open the project folder and select **Code Map** in the Activity Bar. The analysis runs in the background and shows its progress.
3. Pick an API in the list. Its path opens in a tab.
4. Click a step of the path to open its code beside the map.

To start from code instead, click **Show in Code Map** above a method that handles an API, a schedule or a
message, or right-click any method in a Java or Rust file.

## What it follows in Java

| Part | Support |
|---|---|
| Endpoints | Spring MVC and WebFlux annotations in Java controllers |
| Scheduled jobs | `@Scheduled`, Quartz jobs, with their time as far as the source tells it; `@XxlJob` handlers by their name |
| Message listeners | `@KafkaListener`, `@RabbitListener`, `@JmsListener`, `@SqsListener`, `@PulsarListener`, `@RocketMQMessageListener` |
| Code at the start | `@PostConstruct`, `ApplicationRunner`, `CommandLineRunner`, `InitializingBean`, `SmartInitializingSingleton` |
| Filters and interceptors | Servlet, Spring Security and WebFlux filters and `HandlerInterceptor` classes that lead to data. They are listed on their own: which requests they run on isn't worked out |
| Events | `publishEvent` to `@EventListener`, `@TransactionalEventListener` and `ApplicationListener` |
| Calls | Injected beans and their implementations; between several, by `@Primary`, `@Qualifier`, `@Resource`, the name of the field or type arguments; inherited methods as the class of the object runs them |
| Transactions | `@Transactional` on methods and classes, shown on each step |
| Data access | MyBatis XML and annotations, MyBatis-Plus, `JdbcTemplate`, `EntityManager`; Spring Data repositories, also those for MongoDB, Elasticsearch, Redis and others without SQL; `MongoTemplate`, `ElasticsearchOperations`; QueryDSL with `JPAQueryFactory`, `JPAQuery` and `QuerydslRepositorySupport` |
| Tables | Names in the SQL and JPQL of the above, of entities, of what a QueryDSL query starts from, joins, changes or asks in a subquery, and those JPA changes through cascades, join tables and collections; the collection, index or key of an entity that is kept without SQL; no columns |
| Requests to other services | `@FeignClient`, `@HttpExchange`, `RestTemplate`, `RestClient`, `WebClient`, Retrofit, the HTTP clients of Java and Apache, OkHttp. A request goes on to the controller of another module when exactly one matches its method and path. The name of the service decides where a module has that name, and a request to another domain doesn't go on |
| Messages sent | Kafka, RabbitMQ, JMS, SQS, SNS, Pulsar, RocketMQ, Redis, WebSocket, Spring Cloud Stream, mail. Kafka, RabbitMQ, JMS, SQS, Pulsar and RocketMQ messages go on to their listeners in the project when the source tells the name of the queue or topic |
| Not on its own | Aspects, functional routes, events published by a library |
| Not supported | Kotlin and Groovy sources, frameworks other than Spring |

## What it follows in Rust

Support for axum is new. If something is missing or wrong in your project, [tell us](https://github.com/cellaxon/code-map/issues).

| Part | Support |
|---|---|
| Endpoints | axum routers: `route`, `nest`, `merge` and `fallback`, also when they are put together over several functions, files and crates of a workspace. `api_route` and the like of aide, `routes!` of utoipa-axum |
| Middleware and extractors | `from_fn`, `from_extractor` and types with `FromRequest` or `FromRequestParts` that lead to data. They are listed on their own, not as a part of each API |
| Code at the start | `main`, when it leads to data |
| Calls | Functions and methods by the type they are called on, traits and their implementations, also behind `Arc<dyn Trait>` and type parameters |
| Data access | SQLx: `query`, `query_as`, `query_scalar`, their macros, the `query_file` macros, `raw_sql` and `QueryBuilder`; SQL made with `sql_builder`; statements of SeaQuery; Diesel and diesel_async, with their `table!` declarations and `sql_query`; SeaORM, with its entities, their relations and `Statement` |
| Tables | Names in that SQL, also when it is put together with `format!`, constants or `push_str`, or handed to the function that runs it. For SeaQuery, Diesel and SeaORM, the tables that a statement starts from, joins, changes or asks in a subquery |
| Not supported | tokio-postgres, queries that are kept in a variable while the program runs, requests to other services, scheduled jobs, routes and queries that other macros write, tower services of your own, frameworks other than axum |

Code Map reads the source without running it, so the map can be incomplete. It shows where: uncertain connections are
dashed, and the **Gaps** tab lists what it couldn't follow.

## Find your way on a large path

A path with more than 100 nodes opens folded, with the nodes closest to the API. A folded node tells how much data, how
many writes and how many calls are behind it. Click its **+** to show the next nodes, or the **−** that an open node
shows under the pointer to fold what comes after it. The space bar does the same for the selected node.

The minimap at the lower right shows the whole path. Drag on it to move the map, turn the wheel to zoom, and drag its
upper left corner to change its size. The first button below it hides it.

Select the magnifier above the map or press Ctrl+F (⌘F on a Mac) to find nodes on this path by method, class, table or
file name. It also finds nodes that are folded away. The search box of the list looks through the whole project.

## See what your changes affect

Open the **Changes** tab. It compares your files with the last commit, or with the point where your branch left the
branch you choose, and lists the affected APIs with the changed code behind each. Pick one to see the changed steps
highlighted on the map. New, moved and removed APIs are listed too.

Methods, SQL statements, result maps, fields and data types are compared one by one, so comments and formatting don't
count. In Java a constant is followed only within its own class. Changed files that Code Map doesn't read, such as
`application.yml`, are listed at the end. This needs Git, a project in a Git repository, and a trusted folder.

## Fill in gaps with an agent

![The Gaps tab with entries an agent added, their evidence, and the button to confirm them](https://cellaxon.com/assets/products/code-map/filled-en.png)

Select **Fill in with an agent** in the Gaps tab. It starts Claude Code in a terminal if it is installed, opens the
VS Code chat, or copies the instructions for another agent. The first time in a folder, Claude Code asks whether you
trust it: choose "Yes", as "No, exit" is preselected. New entries are marked until you confirm them.

Additions are saved in `.codemap/links.json` in the folder you opened. Commit it, and the whole team sees the same map
and can review additions in a pull request. The file holds class and method names, notes, and the line of code each
entry is based on.

Where there is nothing to add, for example a method that nobody calls any more, the agent says so with its reason. The
place isn't counted as a gap until its code changes. You can say the same yourself with the ✓ button of a gap. Everyone who shares the file then needs 0.4.0 or later; earlier
versions show the map, but report an invalid entry and don't save additions. For a gap at the declaration of a class,
versions before 0.5.1 still list the gap and tell agents that the note can be deleted.

## Privacy

- Your code is analyzed on your computer. The extension makes no network requests and needs no account.
- The Changes tab runs Git on your computer to read earlier versions of your files. It changes nothing in the repository.
- An agent you start reads your code under its own terms and may send it to its provider.
- The extension notes on your computer when you open a file from the map, look up a method, confirm an entry or note that a gap needs nothing: the time,
  the action and a short hash that stands for the project, no names or paths. It is never sent. You can delete the file,
  `usage.jsonl` in the extension's storage folder, at any time.
- In a folder you don't trust, the map works, but changes aren't compared, the MCP server isn't offered to agents in
  VS Code, and no agent and no other editor is started.

## Settings

| Setting | What it does |
|---|---|
| `codemap.openWith` | Where code opens: `vscode` (default) or `idea` for IntelliJ IDEA |
| `codemap.ideaPath` | Full path of the IntelliJ IDEA executable, for example `idea64.exe`, needed for `idea`; `.cmd` and `.bat` scripts don't work |
| `codemap.codeLens` | Shows a link to the map above each method that handles an API, a schedule or a message (on by default) |

## Agents outside VS Code

In VS Code the MCP server is registered by the extension. Other agents need Node.js 22 or later and the path of
`dist/mcp.cjs` in the installed extension's folder, which changes with every update. For Claude Code:

```
claude mcp add code-map -- node <extension folder>/dist/mcp.cjs <project folder>
```

Tools: `list_endpoints`, `trace_endpoint`, `find_usages`, `find_impact`, `list_gaps`, `add_entry_point`, `add_link`, `mark_checked`, `remove_annotation`.

## Questions and problems

See [troubleshooting](https://cellaxon.com/products/code-map/#troubleshooting) first. Then open a [GitHub issue](https://github.com/cellaxon/code-map/issues), which is public, or email contact@cellaxon.com.
Don't send confidential source code.

## License

CELLAXON Code Map is released under the [MIT License](https://github.com/cellaxon/code-map/blob/main/LICENSE). The components it includes are listed, with their own licenses, in [THIRD-PARTY-NOTICES.md](https://github.com/cellaxon/code-map/blob/main/THIRD-PARTY-NOTICES.md).
