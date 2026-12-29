# Project rules

## Public repository

- Keep all project content suitable for a public repository.
- Do not include personal names, private paths, personal devices, private history, credentials, or details about a specific user's environment.
- Use generic terms such as `user`, `maintainer`, and example paths.

## Architecture

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing system boundaries.

- Use TypeScript for the server, push relay, and shared protocol.
- Use Bun for the server runtime, workspaces, and package management. Keep one `bun.lock` at the root. Do not add a monorepo framework.
- Put the server in `apps/server`, the Apple app in `apps/apple`, and the push relay in `apps/push-relay`.
- Keep the server as a feature-based modular monolith. A feature owns its routes, operations, and persistence.
- Import another server feature only through its `index.ts` public interface.
- Keep `app.ts` as HTTP composition and `main.ts` as process startup. Do not put business rules or persistence in either file.
- Keep each API contract with the server feature that owns it. Native clients define their own language-specific types from the public HTTP contract.
- Pi Durable owns agent conversations, messages, tasks, and model execution.
- Keep one ongoing conversation per agent. Use its stable ID for the agent directory. Never derive paths from display names or share custom instructions between agents. The user edits instructions in the app. The agent edits its own with the file tools, without approval. Local tools still have the server user's filesystem authority.
- Use SQLite for other structured server state and the filesystem for workspace files.
- Sync non-sensitive Apple app preferences through iCloud key-value storage. Keep a local copy for offline use. Publish only user edits, never defaults, cached values, or incoming changes. Test conflicts, offline use, reinstalls, and account changes. Keep credentials in Keychain, connections pinned per device, and permissions on the server.
- Keep the Apple app thin. It uses the Homeward API and does not run the agent or own canonical conversation state.
- Keep the push relay stateless. It must never receive prompts, responses, server URLs, or client credentials.
- Do not add a web client or restore the terminal client as a product interface.

## Security

- Authenticate every server operation.
- Bind the server to loopback by default. Remote access requires HTTPS or a loopback SSH tunnel.
- Do not persist provider credentials without encryption. Keep them out of logs, model context, and workspace files.
- Deny external network tools by default. Validate and authorize direct and nested tool actions.
- Give agents the base `read`, `write`, `edit`, and `bash` tools. Run them from a separate workspace for each agent, behind the wall that keeps agents apart. Do not add a tool or a script that runs outside it.
- Give shell commands a clean environment. Do not pass server secrets to tools. Give a command only the saved user secrets that it names, and hide their values in its output. Treat the owner's token as authority to act with the server user's operating-system permissions.
- Check that the person who asks may see the agent, on every route. Answer as if a private agent of someone else does not exist.
- Keep Homeward's Pi and MCP configuration under the Homeward directory. Do not load another Pi installation's user configuration.
- Run model-written JavaScript only in Pi Codemode's restricted runtime.
- Bound output and resource use before enabling code execution.

## Implementation

- Prefer established standards and familiar conventions when they reduce code, complexity, or the effort people and agents need to understand the system. Do not add machinery just to follow a convention.
- Keep all server settings and persistent state in one Homeward directory. Resolve the directory once at startup. Do not write runtime files to the source tree.
- Keep dependencies to the minimum needed for the product. Prefer built-in runtime and platform APIs before third-party packages.
- Add a dependency only when it removes meaningful complexity that the project would otherwise need to own. Record the reason in the change that adds it.
- Do not add a package for behavior that is small, stable, and easy to implement and test locally.
- Make the repository tree the primary explanation of the system. Use precise names, cohesive directories, and small public interfaces so a reader can discover the design by walking the code.
- Keep one concept in one place. Do not add forwarding layers, generic shared folders, or duplicate paths for the same operation.
- Delete obsolete code, tests, dependencies, and documentation when behavior is removed.
- Keep all tests under the root `tests/` directory. Mirror the source tree where that improves discovery.
- Test behavior through public interfaces. Do not import private module files into tests.
- Use strict TypeScript and Biome. Do not add competing formatters or linters.
- Do not add comments to project-owned code. Use clear names, strong types, and simple control flow.
- Keep functions at cognitive complexity 15 or less.
- Keep one blank line between distinct logical steps and between functions.
- Ask a maintainer before changing architecture, security policy, or quality gates.

## Interaction quality

- Prefer familiar native behavior. Preserve focus, drafts, and the reader's place when the layout or connection changes.
- By default, keep the transcript for messages and the three-dot typing bubble below them while Homeward responds. Show completed replies, not streaming fragments. Show diagnostics only in Nerd Mode. Keep the connection spinner and access errors beside the chat title. Other indicators and errors must not displace messages.
- Follow new messages at the bottom. When the user is reading earlier messages, keep that passage in view instead of jumping to the latest reply.
- Move related elements together. For example, the messages and composer should rise with the keyboard. Respect Reduce Motion.
- Verify the whole interaction, not just the final screen. Replay it several times, including interruption and reversal. For motion changes, compare recordings frame by frame with the previous build and any supplied reference.
- Hold secondary interactions to the same standard as chat. Check how a reaction, attachment, or inline control responds to touch, opens, cancels, and returns to its source. Reject flashes, duplicate content, lost focus, or a shifted reading position.
- Check representative layouts and content, including short chats, long mixed-height histories, and larger text. Distinguish simulator observations from device measurements.
- For transcript changes, replay slow drags, reversals, and fast flicks with `bun tests/apps/apple/scroll.ts` on Apple silicon with the iPhone Duo simulator, AXe, and FFmpeg. Set `KEEP_RECORDINGS=1` to inspect the frames.

## Performance

- Treat performance as a product requirement. Keep startup fast, idle memory low, and chat responsive as history grows.
- Preserve the longest reusable prompt prefix. Keep instructions, tool descriptions, and tool order stable. Append changes where the model supports them. Put request-only guidance after reusable history. Never retain old private instructions or delay a permission change for a cache hit.
- For prompt or tool changes, compare consecutive requests at the provider boundary. Test the shared prefix, not just the displayed cache rate. Report only cache reuse the provider confirms.
- For changes that can affect performance, compare the relevant measurements before and after on the same machine and workload. Check time to first visible text for streaming changes.
- Report regressions and tradeoffs. Fix unnecessary work before adding caches, dependencies, or more infrastructure. Do not trade correctness, durability, or security for speed.

## Releases

- Use Semantic Versioning for every release.
- Treat each completed code, API, configuration, packaging, or architecture change made with the maintainer as a release. Group only the changes requested as one coherent outcome.
- Pure wording and agent-policy edits do not consume a version unless they change user-visible behavior or release contents.
- Keep the root package and all workspace package versions identical.
- Use prerelease versions until the project is ready for general use.
- Before reporting a system change as complete, bump the version, run `bun run check` and `docker build .`, commit, push `main`, and push a release tag.
- GitHub Actions makes the release from the tag. It runs the checks, builds, signs and notarizes the Mac app, publishes the GitHub release, and offers the update to the Mac app. It also uploads the iPhone and iPad app to TestFlight for the internal group only. A person decides if an external group gets a build. Do not publish these by hand. If a step fails, fix the cause and run the failed jobs again.
- Use an annotated tag with a title, an empty line, and the release notes. Write the notes in Markdown without emoji, because TestFlight refuses them, and use `git tag -a --cleanup=verbatim -F <file> v<version>`.
- Release only from a clean `main` branch after the required checks pass.
- Tag releases as `v<version>`. GitHub marks a version with a hyphen as a prerelease.
- For each release, increase `CURRENT_PROJECT_VERSION`, also when only the server changed. Set the macOS `MARKETING_VERSION` to match, for example `0.1.76` for `0.1.0-alpha.76`, because the update window shows it. `apps/apple/verify-release.sh <tag>` checks these before the build.
- Keep the signing secrets only in the `release` environment, which only version tags can use. Do not give them to other workflows or print them.
- Never commit or print the private update key.
- Keep release notes in GitHub. Do not add a changelog file.
- Do not publish npm packages until distribution through npm is an explicit project decision.

## Documentation

- `README.md` and `ARCHITECTURE.md` are the only project documentation files. Do not add a contribution guide, installation guide, feature guide, or generated documentation.
- Keep basic usage in `README.md` and system design in `ARCHITECTURE.md`.
- `AGENTS.md` is agent policy and `LICENSE` is legal metadata. They are not project documentation.
- Express implementation details through the code tree, names, types, and public interfaces instead of prose or code comments.
- Write `ARCHITECTURE.md` in ASD-STE100 Simplified Technical English.
- Use short sentences, direct instructions, and consistent terms.
- Use Mermaid when a diagram explains the system more clearly than text.
- Describe current behavior as current and planned behavior as planned.
