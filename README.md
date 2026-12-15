[![License Apache-2.0 OR MIT](https://img.shields.io/badge/License-Apache--2.0%20OR%20MIT-green?label=LICENSE)](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/blob/main/LICENSE)
[![CI Build and Test](https://img.shields.io/github/actions/workflow/status/Open-CMSIS-Pack/CMSIS-Developer-Assistant/ci.yml?logo=arm&logoColor=0091bd&label=CI%20Build%20and%20Test)](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/actions/workflows/ci.yml?query=branch:main)

# CMSIS Developer Assistant

![CMSIS Developer Assistant workflow](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/raw/main/docs/cmsis-developer-assistant.png)

The CMSIS Developer Assistant (CDA) gives an AI agent controlled access to the CMSIS build
system, debugger, target registers, project documentation, and connected
hardware. The AI agent becomes more than a code generator: it can participate in
the complete embedded development lifecycle while you remain in control.

Traditional embedded development is a human-driven loop: understand the
requirements, configure the project, write code, build, flash, debug, analyze,
and repeat. AI-supported development changes where you spend your time. You
define the goal, agree on the specification and test criteria, and review the
result. Your AI coding agent can take on much of the repetitive loop: plan,
implement, build, deploy, observe the real hardware, reason about failures, and
iterate.

## What you can do

- **Turn intent into working embedded software.** Start with a goal and let the
  agent help plan, create, integrate, and verify the implementation.
- **Work across the CMSIS ecosystem.** Bring projects, software packs, tools,
  documentation, and target hardware into one guided workflow.
- **Close the loop on real hardware.** Build and deploy software, observe its
  behavior on the target, reason about failures, and iterate against test
  criteria.
- **Apply expert knowledge.** The agent searches thousands of [knowledge topics](#knowledge-base) to find procedures, examples, and troubleshooting steps relevant to your task and target.

> &#128204; **TIP**
>
> **Working with Zephyr:** use a csolution project to describe the selectable
> Zephyr applications, build configurations, and target hardware. Zephyr and
> `west` still configure and build the application, while CMSIS adds the project,
> programming, debug, peripheral, and trace information used by the development
> tools. See the
> [CMSIS-Zephyr examples](https://github.com/Arm-Examples/CMSIS-Zephyr).
>
> **Working with CMake-native projects:** build with CMake and use a csolution project for
> target configuration, programming, and debugging. See the
> [CMSIS-CMake examples](https://github.com/Arm-Examples/CMSIS-CMake).

## How it works

The extension combines three complementary capabilities:

- **Knowledge** lets agents find topics relevant to the active target with
  `knowledge_search`, read them with `knowledge_get`, and follow relationships
  with `knowledge_expand`.
- **MCP tools** let agents perform those workflows through VS Code: build and
  flash, control the debugger, inspect the target, use serial ports, and read
  project documentation and build artifacts.
- **Target context** gives the agent device- and project-specific knowledge from
  the CMSIS solution, generated build and run descriptions, software packs,
  SVD files, examples, and linked documentation. This lets the agent use the
  configuration and tools selected by the project instead of rediscovering or
  guessing them.

Together, these capabilities help the agent follow repeatable workflows, use
the established CMSIS tools, and base its decisions on the actual target and
project configuration.

The extension helps configure supported coding agents, installs the
`cmsis-help` skill, and provides the indexed knowledge base.
GitHub Copilot in VS Code discovers the MCP server automatically.
The integration has been tested with Codex, Claude Code, GitHub Copilot, and Kimi Code.
Other agents that support MCP may also work; the Agent Skills format adds the
`/cmsis-help` entry point.

The extension does not include an AI model. The agent you choose brings the
model: a hosted model, a model that runs on your machine, or a model behind
your own gateway.

## Requirements

CMSIS Developer Assistant is free to use and works in combination with:

- [CMSIS Solution](https://marketplace.visualstudio.com/items?itemName=Arm.cmsis-csolution) to
  create, configure, and build CMSIS solutions. VS Code installs it together
  with the assistant, which names it as an extension dependency. Version
  1.74.0 or later is needed: `cmsis_query` and `cmsis_action` use its API
  version 3, and the assistant warns at start-up when the installed one is
  older.
- [CMSIS Debugger](https://marketplace.visualstudio.com/items?itemName=Arm.vscode-cmsis-debugger) to
  program and debug Arm Cortex-M targets. A board needs a device that a CMSIS
  software pack describes, and a debug probe that pyOCD supports (for example
  CMSIS-DAP or ST-Link) or a SEGGER J-Link. An Arm FVP simulation model can
  take the place of hardware.
- An AI coding agent that supports MCP; the
  [Agent Skills](https://agentskills.io/) format adds the `/cmsis-help` entry
  point.

## Get started

1. Install [Arm Keil Studio](https://marketplace.visualstudio.com/items?itemName=Arm.keil-studio-pack) and CMSIS Developer Assistant in VS Code.
2. Open the [command palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette) and run
   **CMSIS Developer Assistant: Configure Agent**.
3. In your agent's chat window, describe the outcome you want. For example, ask
   the agent to work with an open CMSIS solution or to create one from an empty
   VS Code window. `/cmsis-help` checks the setup and names the procedure for
   a task (see [Knowledge base](#knowledge-base)).

> &#128204; **TIP**
>
> Try the [CMSIS Developer Assistant examples](https://github.com/Arm-Examples#cmsis-developer-assistant)
> to get started with hands-on projects.

## From first boot to continuous integration

Use the same AI agent with CDA as you move from board setup to automated testing.

- **Bring up hardware.** Find boards, devices, and examples in the CMSIS catalog,
  install verified packs, and configure the target. Consult manuals, datasheets,
  and errata with page citations, then verify the first boot using the debugger
  or serial output.
- **Build software.** Create or extend CMSIS, Zephyr, and CMake-native projects.
  Add components, layers, startup code, and standard I/O. Build the firmware and
  inspect build errors, ELF symbols, memory usage, and linker sections.
- **Debug on target.** Program and run Cortex-M firmware or attach to a running
  target. Step through code and inspect memory, variables, call stacks, registers,
  SVD peripherals, and cycle counts. Diagnose faults, hangs, and timing issues,
  and troubleshoot probes, flash programming, or Arm FVP sessions.
- **Automate in CI.** Ask the agent to help set up GitHub Actions for builds and
  regression tests. Run tests on an Arm Fixed Virtual Platform (FVP) or on
  physical hardware when your CI runner has access to a board.

Example prompts:

- > Which peripherals are used by this application?
- > Create a board layer that separates peripheral interfaces from
  > application logic.
- > Find out why the application enters the HardFault handler and propose a
  > fix.
- > Check whether the GPIO output toggles at the required rate and iterate
  > until the test passes.

## How you stay in control

You set the goal, approve the specification, and decide when the result is
ready. The lifecycle below shows how the agent handles the implementation loop
while you retain the key review and approval points.

![AI Supported Development Lifecycle](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/raw/main/docs/ai-development-lifecycle.png)

Following that lifecycle, a typical workflow is:

1. **Define the goal.** Describe the intended outcome and relevant constraints.
2. **Create and review a specification.** Ask the agent to define requirements,
   interfaces, and measurable test criteria before implementation begins.
3. **Implement and iterate.** Let the agent plan the work, modify the software,
   build and deploy it, observe the real hardware, and reason about failures
   until the agreed criteria are met.
4. **Verify the result.** Review the code and the evidence from builds, tests,
   and target observations before accepting and delivering the result.

The agent works through the same CMSIS project and debugger integrations that
you use in VS Code. Source changes, build output, debug state, and tool results
remain available for review. Actions that affect the target, such as programming
flash or changing execution state, are explicit MCP tool calls and remain
subject to your coding agent's approval settings.

The MCP server listens only on the local machine. It does not expose the
debugger or connected target to the network. Your chosen AI coding agent may
process prompts and tool results according to that agent's own service and
privacy terms.

## Help and feedback

- Enter in the agent chat window `/cmsis-help` or ask “What can I do with CMSIS Developer Assistant?”
- Report problems and request features in
  [GitHub Issues](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/issues).
- Use **CMSIS Developer Assistant: Copy Recent Problems** to collect relevant
  errors and warnings when reporting a problem.
- See the [user guide](docs/user-guide.md) for the full tool reference, settings,
  agent registration, and troubleshooting.
- See [CHANGELOG.md](CHANGELOG.md) for release notes.
- Report security vulnerabilities as described in
  [SECURITY.md](https://github.com/Open-CMSIS-Pack/.github/blob/main/SECURITY.md).

## Commands

Open the
[command palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette)
and type **CMSIS Developer Assistant** to find the commands below. Every command
name is prefixed with **CMSIS Developer Assistant:**.

| Command | What it does |
|---------|--------------|
| **Configure Agent** | Register selected AI agents, install the `cmsis-help` skill, and optionally add tool rules to agent instruction files. |
| **Select Target Window** | Choose which VS Code window receives agent calls, or use automatic selection. |
| **Release Serial Port** | Return an agent-held serial port to the Serial Monitor or another application. |
| **List Target Documentation** | List the current target's manuals, datasheets, Arm documents, and imported PDFs. |
| **Index Target Documentation** | Index all target PDFs now so searches are immediately available. |
| **Import Document for Current Target** | Add a document that is not supplied by a software pack (a file or a URL) to the target's documents, for you or, when it is a URL or a file inside the project, for the project. In the CMSIS Solution view (CMSIS Solution 1.74.0 or later), **Add Document** on the board or device does the same. |
| **Open Pack Docs Panel** | Inspect target documents, SVD peripherals, index state, and documentation tools. |
| **Open Knowledge Browser** | Search the knowledge base and explore relationships between topics. |
| **Build Local Knowledge Indexes** | Check the knowledge units of the solution (`.cmsis/kb/` beside the `*.csolution.yml`, or at the root of the workspace folder) and your own (`.cmsis/kb/` in your home folder, used by every workspace), and build their indexes. |
| **Copy Recent Problems** | Copy recent errors and warnings, with their source and suggested next step. |

For knowledge index build commands, see
[Extending the knowledge base](#extending-the-knowledge-base).

## Knowledge base

CDA ships with thousands of indexed CMSIS and Zephyr
topics, including procedures, concepts, rules, examples, and troubleshooting
guides. Agents search these topics for information relevant to the task or
selected target.

Use **CMSIS Developer Assistant: Open Knowledge Browser** to search and read
topics, explore the knowledge graph by following links between related topics,
and inspect index metadata.

### Extending the knowledge base

User knowledge gives AI agents guidance on project conventions, board bring-up,
and troubleshooting. Each knowledge entry is a Markdown file.
The [CDA User Knowledge example](https://github.com/Arm-Examples/CDA-User-Knowledge) explains how to create a knowledge entry.

User knowledge can be personal and available across your workspaces, or shared
with everyone who works on a specific project.

| Scope | Markdown source folder | Index |
|-------|------------------------|-------|
| Personal, across workspaces | `~/.cmsis/kb/` | `~/.cmsis/knowledge.db` |
| Shared with the project | `<solution-dir>/.cmsis/kb/` | `<solution-dir>/.cmsis/knowledge.db` |

> &#8505;&#65039; **NOTE**
>
> `~` denotes your home directory on Windows, macOS, and Linux. On Windows it
> typically means `%USERPROFILE%`, for example `C:\Users\your-name`.

The solution directory is the folder containing the active `.csolution.yml` file
(the workspace folder when the solution is at its root). When units are new or
have changed, the extension offers to build their index. The command **CMSIS
Developer Assistant: Build Local Knowledge Indexes** builds both indexes at any
time: every index whose folder has units.
Open the Knowledge Browser to verify that your units appear in search results.

A unit starts with a front matter block that has five required fields. The text
follows in Markdown:

```markdown
---
id: rule-no-heap
type: rule
title: "No heap in the firmware"
summary: The firmware uses no heap. Use static buffers and RTOS memory pools instead of malloc and new.
status: draft
---

Do not call `malloc`, `calloc`, `realloc`, or `free`, and do not use `new`.
Allocate buffers statically, or take them from an RTOS memory pool.
```

| Field | Value |
|-------|-------|
| `id` | A unique name: lower-case letters, digits, `-`, `_`, and `.`, starting with a letter or a digit |
| `type` | `concept`, `procedure`, `rule`, `pattern`, or `troubleshooting` |
| `title` | One line |
| `summary` | Up to 40 words; a search returns the summary |
| `status` | `draft`, `reviewed` or `user` (you wrote it yourself) |

A unit should also name the license of its text (`license`, an SPDX
identifier); a build warns when it is missing.

Each build checks all units and lists errors and warnings in the **Problems** view
with file and line. The index is written when no unit has an error, and the
agent finds the new units with its next search.

Commit a project's units in `.cmsis/kb/` and add `.cmsis/knowledge.db` to
the `.gitignore` of the folder that holds `.cmsis/kb/`: the index
is built from the units, and when that folder of a clone is opened, the
extension offers to build it.

Agent Skills (`SKILL.md` files with `name` and `description`) use a different
format and are not read as units. See
[Your own knowledge](docs/user-guide.md#your-own-knowledge) in the user guide
for the optional fields such as `applies_to` and `symptoms`, the checks of a
build, and how to turn a skill into units.

Authors of CMSIS-Packs can ship a prebuilt index in the `.knowledge/` directory of a pack. See [MicroBit V2 BSP](https://github.com/Open-CMSIS-Pack/MicroBit_V2_BSP) for an example.

## Documentation RAG

Reliable embedded development depends on the exact documentation for the
selected device and board. Register definitions, peripheral behavior, hardware
constraints, and errata can vary between device families and revisions. Access
to the relevant manuals lets the AI agent ground its guidance in authoritative,
target-specific evidence instead of relying on generic assumptions.

CDA includes a local **retrieval-augmented generation
(RAG)** system for querying technical documentation relevant to the current
CMSIS target. It discovers target-specific manuals and PDFs, extracts their
content, and indexes it for lexical search, giving additional weight to
headings. RAG finds the most relevant passages for a question and supplies them
to the AI agent as context, making large documentation sets practical to use.

Through MCP tools, the AI agent can search and retrieve relevant documentation
pages and CMSIS-SVD peripheral information. Because retrieval and indexing are
local and scoped to the selected target, the system is lightweight and well
suited to precise queries about devices, registers, bit fields, and other
embedded-software terminology.

> &#8505;&#65039; **IMPORTANT**
>
> Many CMSIS Device Family Packs (DFPs) and Board Support Packs (BSPs) reference
> manuals for their devices or boards. In some cases, the CMSIS Developer
> Assistant cannot access those documents directly.
>
> Open the documents of the board or device in the CMSIS Solution view (CMSIS Solution
> 1.74.0 or later) to see which documents are available to the agent. If a required manual
> is missing, download a copy and use **Add Document…** there, or run **CMSIS Developer
> Assistant: Import Document for Current Target** from the Command Palette.

Documentation tools are enabled by default. Disabling
[`cmsis-developer-assistant.packDocs.enabled`](https://code.visualstudio.com/docs/configure/settings#_extension-settings)
removes them from the AI agent's tool list after the VS Code window is reloaded.

## Working with multiple VS Code windows

In this context, a window is a separately opened VS Code window, whether it
contains a workspace or is empty. Each has its own extension host and may have
its own workspace folders, projects, and debug sessions. One window acts as the
router and forwards AI agent requests to the appropriate window. Other windows
act as workers and run requests for their own projects and debug sessions.
Router election and target-window selection are automatic in most cases.

The CDA status-bar item shows **R** for the router and
**W** for a worker. Click it, or run **CMSIS Developer Assistant: Select Target
Window**, to choose which window the agent should use.
