# Changelog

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
