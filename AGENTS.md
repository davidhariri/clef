# Project rules

## Public repository

- Keep all project content suitable for a public repository.
- Do not include personal names, private paths, personal devices, private history, credentials, or details about a specific user's environment.
- Use generic terms such as `user`, `maintainer`, and example paths.

## Architecture

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing system boundaries.

- Use TypeScript for the server, push relay, and shared protocol.
- Keep the repository as npm workspaces without a monorepo framework.
- Put the server in `apps/server`, the Apple app in `apps/apple`, the push relay in `apps/push-relay`, and shared API contracts in `packages/protocol`.
- Keep the server as a feature-based modular monolith. A feature owns its routes, operations, persistence, and tests.
- Import another server feature only through its `index.ts` public interface.
- Keep `app.ts` as HTTP composition and `main.ts` as process startup. Do not put business rules or persistence in either file.
- Keep shared protocol contracts client-safe. Protocol code may depend on Zod but not on server code or Pi packages.
- Pi Durable owns agent conversations, messages, tasks, and model execution.
- Use SQLite for other structured server state and the filesystem for workspace files.
- Keep the Apple app thin. It uses the Clef API and does not run the agent or own canonical conversation state.
- Keep the push relay stateless. It must never receive prompts, responses, server URLs, or client credentials.
- Do not add a web client or restore the terminal client as a product interface.

## Security

- Authenticate every server operation.
- Bind the server to loopback by default. Remote access requires HTTPS or a loopback SSH tunnel.
- Keep provider credentials encrypted and out of logs, model context, and workspace files.
- Deny external tool access by default. Validate and authorize direct and nested tool actions.
- Run model-written JavaScript only in Pi Codemode's restricted runtime.
- Bound output and resource use before enabling code execution.
- Do not expose a host shell or pass server secrets to workers.

## Implementation

- Keep dependencies to the minimum needed for the product. Prefer Node and platform APIs before third-party packages.
- Add a dependency only when it removes meaningful complexity that the project would otherwise need to own. Record the reason in the change that adds it.
- Do not add a package for behavior that is small, stable, and easy to implement and test locally.
- Delete obsolete code, tests, dependencies, and documentation when behavior is removed.
- Add behavior through a public interface and test the behavior, not private implementation details.
- Use strict TypeScript and Biome. Do not add competing formatters or linters.
- Do not add comments to project-owned code. Use clear names, strong types, and simple control flow.
- Keep functions at cognitive complexity 15 or less.
- Keep one blank line between distinct logical steps and between functions.
- Ask a maintainer before changing architecture, security policy, or quality gates.

## Documentation

- Write documentation in ASD-STE100 Simplified Technical English.
- Use short sentences, direct instructions, and consistent terms.
- Keep usage in `README.md` and system design in `ARCHITECTURE.md`.
- Use Mermaid when a diagram explains a system or process more clearly than text.
- Document each fact once and link to its owner.
- Describe current behavior as current and planned behavior as planned.
