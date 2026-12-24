# Changelog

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
