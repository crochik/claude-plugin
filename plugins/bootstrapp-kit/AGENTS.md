# Using bootstrapp-kit outside Claude Code

The useful parts of this kit are harness-neutral. Using them in any harness
is subject to the same license as the plugin (see [LICENSE](LICENSE)):

- **Skills** (`skills/*/SKILL.md`) follow the Agent Skills format: a folder
  with a `SKILL.md` whose frontmatter has `name` and `description`, plus
  `references/` and `scripts/`. Harnesses that support skills can load the
  `skills/` folder directly. Others can include a skill's `SKILL.md` in the
  system prompt or project instructions and let the agent read the
  referenced files on demand.
- **Helper scripts** are plain Node 18+ with no dependencies:
  - `skills/bootstrapp/scripts/bootstrapp-state.mjs status|check|plan|record`
  - `skills/bootstrapp-apiscript/scripts/check-apiscript.mjs <files>`
  - `skills/bootstrapp-client/scripts/install_generator.sh [--update] [url]`
    and `generate_api.sh [--clean] <spec> <outdir> <build>` (bash: install and run the
    BootstrApp client generator, `openapi-gen`, from
    `https://kit.bootstrapp.cloud/ClientGenerator/openapi-gen-<platform>.tar.gz`)
- **MCP server**: configure an HTTP (streamable) MCP server named
  `bootstrapp` pointing at the URL in [.mcp.json](.mcp.json). It uses OAuth;
  the harness must support the MCP authorization flow. The platform
  reference the skills rely on (platform notes, tool reference, schema
  conventions, the ApiScript rule book, access control) is served by the
  server as `bootstrapp://reference/<file>` resources, and its
  `instructions` point any client at them, so the harness needs MCP
  resource support (or the agent will only see the tools).
  The server has about 140 tools. Harnesses that load tools on demand
  (Claude Code, Cursor 2.3+, VS Code, OpenAI models with tool search) can
  use the URL as is. For one that sends every tool definition on every turn
  (many chat apps, smaller or local models), append `?tools=core`: the list
  shrinks to about 25 core tools plus `tool_search` and `call_tool`, which
  reach every other tool. `?tools=access,files` gives the core plus those
  groups.

Claude Code specifics you can ignore elsewhere: `commands/` (slash command
shortcuts that load the skills), `agents/` (optional subagents for
context-heavy analysis), and `${CLAUDE_PLUGIN_ROOT}` (replace with the path
where you placed this folder).

## Minimal setup for another agent

1. Make the seven skill folders available to the agent.
2. Add the `bootstrapp` MCP server.
3. Add to the project instructions:

   > For any work involving BootstrApp, read
   > `<kit>/skills/bootstrapp/SKILL.md` first, then the skill it points to
   > for the task. Run `<kit>/skills/bootstrapp/scripts/bootstrapp-state.mjs
   > status` before changing anything under `bootstrapp/`.
