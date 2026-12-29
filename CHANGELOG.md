# Changelog

## 0.10.1

- Fixed: when you picked a statement on the open path in the search or in the details of a table, its details said that the tables are not known, although they are.

## 0.10.0

- New: the details of a statement show its SQL, laid out line by line, from mapper XML, annotations and code. A button copies it. Dynamic parts of MyBatis stay as they are written, and what is only known while the program runs is shown as `${…}`.
- New: queries of QueryDSL (`JPAQueryFactory`, `JPAQuery`, `QuerydslRepositorySupport`). The map shows what they do and to which tables: those they start from, join, change or ask in a subquery, also when the query is put together in several methods.
- New: SeaORM for Rust. The map leads from the entities to their tables, through relations, joins, subqueries and rows that are written, and to the SQL of a `Statement`. A change of an entity leads to the APIs that use it.
- Java: a method that a Spring Data repository gets from an interface of your own leads to the class that implements it. Before, it was taken for a query made of its name.
- Rust: what a generic function returns is known from what it is given, so fewer calls are uncertain.

## 0.9.1

- Fixed: Show all could leave nodes under the minimap when the path filled the map, for example with the details at the bottom or beside an open file. The path now gets a little smaller when it has to, so that all of it is in sight.

## 0.9.0

- New: a minimap of the whole path at the lower right of the map. Drag on it to move, turn the wheel to zoom, and drag its upper left corner to change its size. A button below it hides it. The size is kept.
- New: fold what comes after a node with the − on it, with the space bar or in the details, and show it again with the +. A folded node tells how much data, how many writes and how many calls are behind it.
- Paths with more than 100 nodes now open folded, with the nodes closest to the API. That is also much faster: a path with 2,000 nodes opens in less than a second.
- New: find a node on the path that is shown, with the magnifier above the map or Ctrl+F. It also finds nodes that are folded away, and unfolds the way to them.
- When you pick a table in the details, the nodes that use it stand out on the map.
- The Mermaid diagram is copied as the path is shown, with its folded nodes.
- Fixed: when a new analysis finished while you moved or zoomed the map, the map jumped back. The details of a table no longer close when that happens.
- The README and the screens use the same terms throughout.

## 0.8.0

- Rust: queries of Diesel and diesel_async. The map leads to the tables that a query starts from, joins or changes, as `table!` declares them, and a change of a table in the schema leads to the APIs that use it.
- Rust: statements made with SeaQuery and SQL made with `sql_builder`, with their tables.
- Rust: SQL is found in more places: handed over as an argument, in a list or a tuple, returned by a closure, or taken from a constant of a trait.
- The first analysis of a large project reads its files in several threads, and analyzing again after a change takes less time. Small projects are read as before.

## 0.7.0

Tested with ten large open source projects, five in Rust with axum and five in Java with Spring. This is what came out of it.

- Fixed: reading a Rust project did not end when several modules bring in each other with `pub use x::*`. If Code Map stayed at "Analysing" for your project, this is why.
- Fixed: an API could look as if it reads nothing when a MyBatis-Plus mapper has a `selectList` of its own that calls the inherited `selectList(wrapper)`.
- Rust: endpoints of aide (`api_route`, `get_with` and others) and of utoipa-axum (`routes!` with `#[utoipa::path]`), and routers in blocks that depend on `#[cfg]`.
- Rust: SQL that is handed to a function that runs it is shown with the caller. Fewer endpoints are listed twice, and fewer calls are uncertain.
- Spring Data repositories for MongoDB, Elasticsearch, Cassandra and others are no longer listed as interfaces without an implementation. The map shows the collection, index or key, also for `MongoTemplate` and `ElasticsearchOperations`, and you can find APIs by it.
- Jobs of XXL-JOB (`@XxlJob`) and listeners of RocketMQ (`@RocketMQMessageListener`) are in the list. A message sent with `RocketMQTemplate` leads on to the listeners of its topic and tag.
- Fewer uncertain calls in Java: `Outer.this`, chained setters of Lombok, builders of libraries, and methods of the same name that differ in lists, dates or functions.
- The Gaps tab leaves out classes without source that only hold or convert values.

## 0.6.0

- New: Rust projects with axum and SQLx. The list shows the endpoints of the routers, and the map leads from the handler through services and traits to the SQL and its tables. Middleware and extractors that lead to data and `main` are in the list as well. The Changes tab, gaps, notes and the MCP server work as they do for Java. See the README for what is followed and what is not.

## 0.5.1

- The ✓ button is there for every uncertain connection, also for those at the declaration of a class: SQL that was not found for a method the mapper inherits, an entity that was not found, or several classes of the same name. The gap comes back when the declaration changes. Agents can do the same with `mark_checked`, for one gap or for all of the class. Versions before 0.5.1 still list these gaps and tell agents that the note can be deleted, so update everyone who shares the file.
- Fixed: links and notes showed the date in UTC, so in Korea anything saved before 9 in the morning had the date of the day before. `.codemap/links.json` now keeps the time in UTC, and everyone who shares the file sees the date in their own time zone. Dates saved earlier are shown as they are.

## 0.5.0

- A message leads on to the listeners in the same project that receive it: Kafka, RabbitMQ, JMS, SQS and Pulsar, by the name of the topic or queue, a constant or a property such as `${orders.topic}`.
- A request to another service leads on to its controller when that is in another module of the same project and exactly one endpoint matches the method and the path. The name of the service decides where a module has that name.
- Interceptors (`HandlerInterceptor`) that lead to data are in the list. Like filters, they are listed on their own, not as a part of each API.
- Quartz jobs show when they run, such as `cron 0 0 6 * * ?` or `every 5 min`, when the source tells it.
- Requests made with Retrofit are shown with their method and path.
- The ✓ button of a gap notes that there is nothing to add, with a reason if you like. The gap comes back when its code changes, and a button in "Looked at, nothing to add" takes the note back.
- A connection that skips a row of the map is drawn around the steps between. It ran behind them and looked as if it started there.
- An address that comes from a setting is shown by the name of the property, `${stock.url}`, instead of the field that holds it.

## 0.4.1

- Quartz jobs are in the list without an agent: classes that implement `Job` or extend `QuartzJobBean`. Classes that share a base job are listed one by one, each with its own path.
- Filters that lead to data are in the list as well: servlet filters such as `OncePerRequestFilter`, the login filters of Spring Security and WebFlux filters. They are listed on their own, not as a part of each API.
- Fixed, new in 0.4.0: the path of an API ended at its handler when the handler comes from a base controller and calls a method that each controller fills in.

## 0.4.0

- See where a path leaves the application: requests to other services with `@FeignClient`, `@HttpExchange`, `RestTemplate`, `RestClient`, `WebClient` and other HTTP clients, and messages sent to Kafka, RabbitMQ, JMS and others, with the address or topic as far as the source tells it.
- List what runs at the start: `@PostConstruct`, `ApplicationRunner`, `CommandLineRunner` and others. Constructors are followed as well.
- Copy a path as a Mermaid diagram with the button above the map.
- `@Transactional` is shown on the steps it applies to.
- A link above each method that handles an API, a schedule or a message leads to the map. The setting `codemap.codeLens` hides it.
- Far fewer uncertain calls. An inherited method runs the methods of the class it is called on, so a base class shared by many services no longer leads to all of them. The types of list elements, method references and lambdas are followed. In one large project the APIs marked as uncertain went from 350 to 74 of 616.
- An agent can note that a gap was looked at and needs nothing, with the new tool `mark_checked`. The Gaps tab lists these places apart and asks again when their code changes. Versions before 0.4.0 report such an entry in `.codemap/links.json` as invalid and do not save additions, so update everyone who shares the file.

## 0.3.3

- When an interface has several implementations, Code Map now follows the one that Spring takes where the source decides it: by `@Primary`, `@Qualifier`, `@Named`, `@Resource` or the name of the field. A bean that depends on a profile or a condition stays uncertain.
- Implementations for other type arguments are left out: `Handler<Order>` no longer leads to the handler of `Refund`.
- The Gaps tab and `list_gaps` list calls with the same candidates once, with the number of the others. In one large project the items with several implementations went from 527 to 214.
- One link is enough for a bean: what an agent finds out about one call also settles the other calls on the same bean in that module.

## 0.3.2

- The Gaps tab lists far fewer things that cannot matter: reading, setting and building data classes without source, such as those generated from a schema, and calls on what a library returns. In one large project the uncertain items went from 2,595 to 1,105.
- Follow calls on what a generic method passes on, such as `proxyOf(this).load()`.
- A library is no longer taken for part of the project because the project replaces one of its classes.

## 0.3.1

- An API is no longer missing from the list when its method differs from another one only in an array, such as `remove(Long)` and `remove(Long[])`.
- Reading the attributes of an annotation is no longer shown as an uncertain call.

## 0.3.0

- See what your changes affect. The new Changes tab lists the APIs, jobs and listeners whose path runs through code you have changed: since the last commit, or since your branch left the one you choose. It also shows APIs that are new, moved or removed, the changed methods, SQL and types, and changed files that Code Map does not follow. The changed steps are highlighted on the map. Comments, formatting and code that only moved within a class do not count.
- Agents can ask the same with the new tool `find_impact`.
- The details of a helper method that is left out of the paths, and the method at the cursor, now lead to the APIs that use it.

## 0.2.1

- MyBatis-Plus: the built-in methods of `BaseMapper`, `IService`, `ServiceImpl`, `Model` and `Db`, and chains such as `lambdaQuery()`, lead to the table of their entity, named by `@TableName` or the class. Default methods of a base mapper shared in the project count for the mapper that is called. A prefix set in the configuration is not added, and tables joined in a wrapper are not found.
- JPA: saving or deleting an entity also shows the tables that may change with it, through `cascade`, `orphanRemoval`, join tables and `@ElementCollection`. They are marked "through a relation".
- An entity is no longer missing for some interfaces that are read through the class behind them.

## 0.2.0

- Find the APIs of a table. Search for a table to see the APIs that write it, those that only read it, and the SQL they use. SQL steps on the map show their tables. Names come from MyBatis XML and annotations, `@Query`, `JdbcTemplate`, `EntityManager` and entities; a name that is put together while the program runs is marked as uncertain.
- Follow events inside the application: `publishEvent` leads to the methods with `@EventListener` or `@TransactionalEventListener` and to the `ApplicationListener` classes that hear the event. When the type of an event is not known, the Gaps tab says so. What an agent added before is kept.
- An entity without `@Table` shows the table name Spring Boot gives it by default.
- Agents see the tables in `trace_endpoint`, and `find_usages` accepts the name of a table.
- Follow calls on objects made with a Lombok builder.

## 0.1.4

- Show the text of constants in paths, schedules and topics: `@GetMapping(Api.ORDERS + "/{id}")` is listed as its path.
- A path that is too long for the width of the map runs from top to bottom, so that its SQL is in sight. The turn button still sets the direction you want.
- Read packages named `out`, `build`, `target`, `bin` or `dist`. They were left out without a word, which cut paths short in projects with ports and adapters.
- A connection added for an uncertain call now replaces it on the map and closes the gap.
- Security, on Windows: opening a file from `codemap serve`, or starting Claude Code to fill gaps, could run a program of the same name from the project folder. Only programs in PATH are started now.
- The map and the list recover when the first analysis fails and a later one succeeds, show the right project in workspaces with several folders, and notice when a folder with a dot in its name is deleted.
- A slash can be typed into the settings, and Forward works after an earlier API has disappeared.

## 0.1.3

- List scheduled methods (`@Scheduled`) and message listeners (Kafka, RabbitMQ, JMS, SQS, Pulsar) next to the APIs, with the path to their data. They no longer have to be added by an agent; what was added before is kept.

## 0.1.2

- Resize the details of the map by dragging their edge, on the right and at the bottom. Double-click the edge to reset it.

## 0.1.1 - 2026-12-24

- Rewrite the store page for people who use the extension, with screenshots and links to the help in English and Korean.

## 0.1.0 - 2026-12-24

- Map each Spring endpoint to the services, MyBatis mappers or Spring Data repositories, and SQL statements, entities and DTOs behind it.
- Open a file by clicking its node, in VS Code or IntelliJ IDEA.
- Find the APIs that use a class, mapper or SQL statement, by name in the map or from the method at the cursor.
- List what the map does not know: uncertain calls, unreached code that leads to data, unreadable files.
- Offer the same map to coding agents through an MCP server. Agents can add missing entry points and calls, with evidence, for a person to confirm.
- Show how many files have been read while a project is analysed.
- List APIs and gaps in the side bar, with settings and help. The details of the map can be moved to the right or the bottom, or closed.
- Start an agent that fills in gaps with one button, and see what was filled in and what still needs a person to confirm it.
