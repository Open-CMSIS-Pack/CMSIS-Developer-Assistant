# CMSIS Developer Assistant user guide

The reference for the extension: installation and agent setup, the VS Code
commands, every MCP tool, the installed skill and the knowledge index, the
tool rules, the settings,
networking with several windows, manual agent registration, other languages,
how it works, and the known limitations. The [README](../README.md) is the
short version for the Marketplace page.

> &#8505;&#65039; **About this extension**
>
> - The CMSIS Developer Assistant originated as a fork of [DebugMCP](https://github.com/microsoft/DebugMCP) by Microsoft and is now developed independently by Arm within the [Open-CMSIS-Pack](https://www.open-cmsis-pack.org/) project.
> - Version numbers were inherited from DebugMCP and continue its 2.x line; they do not start at 1.0.
> - Tools, parameters, and settings may still change between releases.

The Arm® CMSIS Developer Assistant extension connects AI coding agents to the debugger in Visual Studio Code. It runs a local [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server that exposes the debug session as tools, so that an agent can drive the [Arm CMSIS Debugger](https://marketplace.visualstudio.com/items?itemName=Arm.vscode-cmsis-debugger) against Arm Cortex®-M devices the same way a developer does: build, flash, run to a breakpoint, and look at the target.

- Starts the CMSIS Solution actions (build, load, load & debug, attach) and controls execution with breakpoints, logpoints, and stepping.
- Reads memory, core registers, and device peripheral registers (from CMSIS-SVD), decodes fault status registers, and measures cycles with the DWT counter.
- Programs Flash, resets the target, and communicates over serial (UART) ports.
- Works with GitHub Copilot, Claude Code, Claude Desktop, Cline, Cursor, Codex, Gemini CLI, Kilo Code, Kimi Code, Roo Code, Antigravity, and any other MCP-compatible assistant.
- Runs the MCP server on `localhost` only, with no credentials needed. Debugging, document search, and knowledge retrieval run locally; catalog lookups and requested downloads contact external services.
- Also debugs applications in other languages (Python, JavaScript/TypeScript, Java, C#, C/C++, Go, Rust, PHP, Ruby) through the respective VS Code debug extensions.
- Palette commands (**CMSIS Developer Assistant: …**) cover the human side: registering agents (which also installs the `cmsis-help` skill), choosing the target window when several VS Code windows are open, releasing a serial port, copying the recent problems, and — with the documentation system — listing, indexing and importing the target's documentation and opening the Pack Docs panel and Knowledge Browser. See [Commands](#commands).

For Arm Cortex-M targets, use it together with these extensions (all included in the [Arm Keil® Studio pack](https://marketplace.visualstudio.com/items?itemName=Arm.keil-studio-pack)):

- [Arm CMSIS Debugger](https://marketplace.visualstudio.com/items?itemName=Arm.vscode-cmsis-debugger) provides the `gdbtarget` debug configuration and ships pyOCD and GDB. It includes the [CDT™ GDB Debug Adapter](https://marketplace.visualstudio.com/items?itemName=eclipse-cdt.cdt-gdb-vscode), the [Peripheral Inspector](https://marketplace.visualstudio.com/items?itemName=eclipse-cdt.peripheral-inspector), and the [Serial Monitor](https://marketplace.visualstudio.com/items?itemName=ms-vscode.vscode-serial-monitor).
- [Arm CMSIS Solution](https://marketplace.visualstudio.com/items?itemName=Arm.cmsis-csolution) generates the `launch.json` from a _csolution project_ and provides the build, load, and debug actions that the agent drives.

## Installation

Download the `cmsis-developer-assistant-<platform>-<version>.vsix` for your host from the [GitHub releases](https://github.com/Open-CMSIS-Pack/CMSIS-Developer-Assistant/releases) and install it:

```sh
code --install-extension cmsis-developer-assistant-<platform>-<version>.vsix
```

Reload the VS Code window afterwards. VS Code installs the Arm CMSIS Solution extension together with the assistant, which names it as an extension dependency; for that the Marketplace (or Open VSX, in an editor that uses it) has to be reachable, unless CMSIS Solution is installed already. To build the extension from source, see [CONTRIBUTING.md](../CONTRIBUTING.md).

### Connecting an AI agent

The extension activates on startup and serves MCP at `http://localhost:3001/mcp`. GitHub Copilot in VS Code finds the server automatically through the registered `McpServerDefinitionProvider`; nothing needs to be edited.

For other agents, the extension shows a two-step setup on first activation: step 1 writes the server into the configuration of every agent you select and installs the [`cmsis-help` skill](#agent-skills) into your personal skills directories, and step 2 offers to add the [tool rules](#tool-rules-in-your-agents-rule-files) to your agents' rule files, each change shown as a diff before it is written. The setup can be opened again at any time with the command **CMSIS Developer Assistant: Configure Agent** from the [command palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette). For manual registration, see [Manual agent registration](#manual-agent-registration).

> &#128204; **TIP**
>
> Enable auto-approval for the CMSIS Developer Assistant tools in your AI assistant. A debug session is a long series of small tool calls, and confirming each one interrupts the workflow.

## Starting from an empty VS Code

You do not need an open project to begin. In a VS Code window without a folder the extension is active, the MCP server answers, and an agent can take it from there. Ask it, for example: _"I have an STM32H735G-DK on my desk. Create a Blinky project for it in ~/Projects and stop at `main`."_ The agent then follows the `cmsis-bootstrap` procedure of the knowledge index (`proc-cmsis-bootstrap`; `/cmsis-help` and `knowledge_search` lead to it):

1. **Extensions.** The agent checks that the CMSIS Solution and CMSIS Debugger extensions are installed and asks you to install the [Keil Studio Pack](https://marketplace.visualstudio.com/items?itemName=Arm.keil-studio-pack) when they are not. CMSIS Solution comes with the assistant; the CMSIS Debugger does not.
2. **Questions.** It asks for the board, the folder, and, where you have a preference, the compiler and the debug probe.
3. **Tools.** It writes a `vcpkg-configuration.json` into the new folder. The Arm Tools Environment Manager fetches the tools it names when the folder opens; its download and licence prompts are yours to answer.
4. **Project.** It resolves the board to its packs and creates the solution from an example of the board's pack, a template of the pack, or a minimal project, and builds it once. This step is the `start-cmsis-project` procedure (`proc-start-cmsis-project`): a minimal project (CMSIS CORE, the DFP's startup component, a bare `main`) that every device with a DFP can have, with Arm Compiler 6 unless you prefer another compiler, or an example or template of the board's pack when the tools can list them. The agent needs no shell for it.
5. **Window.** It opens the folder with `cmsis_action open_solution`. For an agent in a terminal (Claude Code, Codex, Gemini CLI) the empty window you started in opens the folder in itself and reloads; the agent reconnects to the server after a few seconds. For a chat inside VS Code (Copilot Chat, Cline, Roo Code), which the reload would end, and for a window that already has another folder open, the folder opens in a **new** window and the agent's later calls go there.
6. **Build, flash, debug.** `cmsis_action build`, then `load_and_debug`, as in [Getting Started](#getting-started).

You can also do any of these steps yourself and let the agent continue. `get_session_status` tells the agent what a window still lacks, and a tool that needs a project answers `NO_WORKSPACE` with the next step when no folder is open.

## Getting Started

1. Open a _csolution project_ in VS Code, or ask the agent to open it: `cmsis_action open_solution` takes the path of the `*.csolution.yml` or of its folder. The Arm CMSIS Solution extension generates a `.vscode/launch.json` with a CMSIS Debugger configuration (for example `CMSIS Debugger: pyOCD` or `CMSIS Debugger: J-LINK`).
2. Make sure your AI assistant lists the CMSIS Developer Assistant as an MCP server.
3. Ask the agent to debug, for example: _"Load and debug the application, then stop at `main`."_ The agent calls `cmsis_action` with `load_and_debug`, which builds if required, programs the device, and attaches the debugger in one step.
4. Continue in natural language: _"Why do we end up in the HardFault handler?"_, _"Show the GPIOA registers"_, _"Read 64 bytes at the stack pointer"_. The agent uses the inspection tools described below and reports what it found.

The extension also installs one agent skill into your personal skills directories: `cmsis-help`, the entry point and health check, which checks the session, the debug windows and the recent problems and names the debug topic or the knowledge procedure that fits the task. Agents that support the [agent skills](https://agentskills.io/) format pick it up automatically. The CMSIS procedures themselves are units of the knowledge index the extension ships: `cmsis-bootstrap`, which takes the agent from an empty VS Code window to a project that builds and debugs (see [Starting from an empty VS Code](#starting-from-an-empty-vs-code)); the project procedures for creating, extending and retargeting csolution and Zephyr projects; `add-board-layer`, which authors a board layer for a new csolution target by interviewing you for the few decisions the packs and the pack documentation cannot answer; `cmsis-debug-live`, a systematic workflow for firmware debugging on hardware, from target-state checks to HardFault root-cause analysis; `cmsis-pack-docs`, page-cited lookups in the target's pack documentation; and `create-csolution-github-action`, which writes a GitHub Actions workflow for the solution. The agent finds them with `knowledge_search` and reads them with `knowledge_get`, scoped to the active target. See [Agent Skills](#agent-skills).

> &#128221; **Note:**
>
> `cmsis_action` is the preferred way to start a Cortex-M debug session. The generic `start_debugging` tool launches a named `launch.json` configuration without the Flash download step and is meant for other languages.

## Commands

Everything the agent does goes through the MCP tools below; the commands are for you. Open the [command palette](https://code.visualstudio.com/docs/getstarted/userinterface#_command-palette) and type **CMSIS Developer Assistant** to find them.

| Command | What it does |
|---------|--------------|
| **Configure Agent** | The first-run setup, on demand: pick the AI agents to register the MCP server with (their configuration files are written for you, and the [`cmsis-help` skill](#agent-skills) is installed into your personal skills directories), then pick the rule files that get the [tool rules](#tool-rules-in-your-agents-rule-files). Run it again after installing a new agent, to reinstall the skill, or to take the rules out of a file. |
| **Select Target Window** | With several VS Code windows open: choose the window that agent calls go to when nothing else names one, or **Automatic** to clear the choice. A click on the **CDA robot icon** in the status bar opens it too; see [Networking and multiple windows](#networking-and-multiple-windows). |
| **Release Serial Port** | Takes back a serial port an agent holds in this window, so the Serial Monitor or a terminal can open it; the agent is told why when it next uses the port. While a port is held, the status bar shows **Serial: COM7 (agent)**, and a click on it runs this command. See [Serial ports](#serial-ports). |
| **List Target Documentation** | Writes the current csolution target's document list — pack manuals and datasheets, Arm documents for the core, your imported and workspace PDFs, each with its index state — to the _CMSIS Developer Assistant_ output channel. The same list the agent gets from `list_target_docs`. |
| **Index Target Documentation** | Extracts and indexes every PDF of the current target now, with a progress notification, so the agent's first search is instant instead of paying for extraction. |
| **Import Document for Current Target** | Adds a document the packs do not ship — a sensor or ADC datasheet, an NDA reference manual, a board schematic: a file or a URL, for the device, the board, a core, a pack, a vendor or every target, for you or for the project (then listed in the project's `.cmsis/docs.yml`, shared with everyone who has the project). It is indexed at once. Where CMSIS Solution has **Add Document**, you can also add it in the CMSIS view. |
| **Open Pack Docs Panel** | A panel showing the resolved target and its documents with their index state, the SVD peripherals with register bit fields, the page store — with two housekeeping actions, each behind a confirmation: _clear extracted text_ (drops every document's extracted pages and search index, re-extracted on next use; downloads stay) and _delete downloaded PDFs_ (removes what `fetch_doc` downloaded, so those documents show as "not fetched" again) — and a runner that executes the documentation tools in place — for checking what the agent will see. |
| **Build Workspace Knowledge Index** | Checks the knowledge units of a workspace folder (`.cmsis/units/**/*.md`) and writes their index, `.cmsis/knowledge.db`. When the index is missing or older than the units, the extension offers this in a notification. Errors and warnings go to the Problems view; an index with errors is not written. See [Knowledge](#knowledge-always-on). |
| **Open Knowledge Browser** | Read-only access to the bundled, pack and workspace knowledge indexes: browse units, filter and search them, read their text and files, and follow their relations. The **active project** search option uses the same target context as `knowledge_search`. |
| **Copy Recent Problems** | Copies the last 50 warnings and errors this window recorded — failed debug-adapter requests, GDB-server errors, failed CMSIS tasks and build errors with file and line, Problems-panel errors, notifications, serial ports that went away — with time, source and next step, to paste into a bug report instead of a screenshot. The same records the agent reads with `get_recent_problems`; each is also written to the _CMSIS Developer Assistant_ output channel as `[problem #N] …` when its log level is Debug (**Set Log Level…** in the Output view). |

The five documentation commands work whether or not the documentation tools are enabled for agents (`cmsis-developer-assistant.packDocs.enabled`); they need a built csolution in the workspace to resolve the target, or fall back to asking you which pack and device to attribute a document to.

## Agent Tools

Tools that expose `timeoutMs` give its range in their schema: most debugging tools accept up to 60 s; `cmsis_action`, `flash`, documentation and build-artefact tools accept up to 600 s. Breakpoint tools and `stop_debugging` use internal waits. `restart_debugging` accepts the argument but uses the configured session-readiness wait instead.

### CMSIS Solution actions

| Tool | Description |
|------|-------------|
| `cmsis_action` | Runs the action buttons of the CMSIS Solution view: `build`, `rebuild`, `clean`, `refresh` (Refresh with the RTE update, for a build that reports "use --update-rte"), `convert` (csolution convert without the RTE update and without a build), `activate_environment` (the Arm Tools Environment Manager's Reactivate Environment, when `vcpkg-configuration.json` changed), `load`, `erase`, `run`, `load_and_run`, `load_and_debug`, `attach`, `detach`, `stop_run`, and `stop_build`, which stops a build that hangs — the one `cmsis_action` started, and only that one; with none of its own running, the build tasks of the window as the view's Stop Build does — or, with no build running, the diagnostic re-run that still checks a finished one. `run` starts the CMSIS Run task alone — the GDB server on the probe, without building or programming — so that `attach` can debug a target that is already running; the pyOCD task resets the target and lets the firmware run, the J-Link task leaves it as it was. On an FVP, a model that ends by itself with exit 0 — an application that prints its result and shuts the model down — is a completed run, not a failure, and the result shows the last lines of the CMSIS Run terminal: the extension keeps what VS Code reports of that task's terminal, and of no other, the last 64 kB of each of the last four runs, in memory only. `open_solution` with `path` (a `*.csolution.yml` or its folder) opens a project: a folder that a window already has open is activated there, any other opens in a new VS Code window that the agent's session then follows; it, `install_pack` and `create_solution` are the actions that work without an open project. `install_pack` with `pack` (`Vendor::Name@version`, the version required) installs one pack through the CMSIS Solution extension (1.72.0 or later; with its API version 3 through `installPacks`, which reports why an install failed) and names the knowledge units it ships; when the pack declares a licence, you are asked in a dialog first, and Cancel installs nothing. Without an active solution every other action says what is missing: a folder (`NO_WORKSPACE`), the CMSIS Solution extension, a csolution file, or the extension's loading of one (`CMSIS_NO_SOLUTION`). `load_and_debug` builds (if needed), programs the device, and attaches the debugger in one step. Every result names the target-type / target-set it ran on; the optional `target` (`MPS3` or `HP@debug`) switches a differing one first (through the extension's API version 3 where it has one, else through `.vscode/cmsis.json`) and verifies it through the extension. Each run is followed as a job: the result names the task, its exit code and the job; a task still running when the wait ends answers with status `running`, `status` waits for it, and a repeated call attaches to it instead of starting it again. A failed `build` adds its error lines with file and line: those csolution recorded in `cbuild-idx.yml`, else those of a diagnostic re-run of `cbuild --log` (setting `build.diagnosticRerun`). Probe actions are refused while a CMSIS Run task, a flash or a debug session holds the probe. When `.vscode/tasks.json` has no CMSIS tasks although the target's cbuild-run.yml names a debugger, the tool runs the CMSIS Solution's _Update Debug Tasks and Launch Configurations_ once and goes on; otherwise it asks for a debugger in **Manage Solution Settings**. |
| `cmsis_query` | Looks up the catalog of the CMSIS Solution extension, Arm's web catalog merged with the installed packs, without a project or a debug session: `what: 'boards'`, `'devices'` or `'examples'`; and `'packs'` (`scope` `all`, `installed`, or, for a `context` of the loaded solution such as `Blinky.Debug+B-U585I-IOT02A`, `used` and `missing`, each missing pack with the `install_pack` call that installs it; `name` filters), `'toolchains'` (the compilers registered in the window's environment), `'debuggers'` (the debug adapters CMSIS Solution knows, not the connected probes) and `'environment'` (the PATH entries, variables and tools CMSIS Solution's tasks run with; values that look like secrets are withheld while `redactSecrets` is on). Every kind needs CMSIS Solution's API version 3 (see _Requirements_). For the catalog kinds, with `vendor` and `name` (for boards also `device`) as case-insensitive regular expressions, and `board` or `device` ids for the examples and templates of a board or device. Each example says whether it comes from the web or an installed pack, a list is capped at `limit` entries (20) and counts the rest, and the answer says when the web catalog could not be reached. With an example's or template's id, `cmsis_action create_solution` (`board` or `device`, `draft`, `path`, and `git` for `git init`) creates the project through CMSIS Solution, which then opens the folder in the window that ran the call: it runs in the window that has that folder open, or, for an agent outside VS Code, in a window without a folder, which reloads. |

### Run control

| Tool | Description |
|------|-------------|
| `start_debugging` | Starts a debug session from a named `launch.json` configuration, or from a source file for languages with auto-generated configurations. Refuses if a session is already active. Without a configuration name it asks you in a picker, and gives up after 30 s (at most 60 s) with the names the agent can pass. |
| `stop_debugging`, `restart_debugging` | Stops the current session, waiting at most 10 s for VS Code to end it, or restarts it and waits until it is ready again. |
| `pause_execution` | Halts a running target without ending the session. |
| `continue_execution`, `step_over`, `step_into`, `step_out` | Resume or step. If a step does not stop within the deadline, the tool pauses the target and reports where the firmware actually was; a `continue_execution` whose wait runs out answers `running` and leaves the target running. |
| `wait_for_stop` | Blocks until the target stops next (breakpoint, fault, step, pause) and returns the stop reason, or a structured timeout. Replaces blind waiting after a `continue_execution`. |
| `reset` | Resets the target inside the live session (breakpoints survive) and verifies that the program counter is at the reset vector afterwards. Selects the method (`auto`, `system`, `core`, `hardware`) and reports honestly when the target did not reset. |

### Breakpoints

| Tool | Description |
|------|-------------|
| `add_breakpoint` | Sets a breakpoint at a source line, optionally with a condition, and reports whether the debugger bound it. GDB tests a condition at every hit, halting the core briefly each time, and the target stops only when it holds. On a running target the tool pauses it to apply the change and resumes it. |
| `add_logpoint` | Prints a message and resumes instead of halting (GDB `dprintf`). Expressions are interpolated with `{expr}`; `{expr:%s}` overrides the format. |
| `remove_breakpoint`, `clear_all_breakpoints`, `list_breakpoints` | Breakpoint management. |

### Inspection

| Tool | Description |
|------|-------------|
| `list_variable_names` | Names and types of the variables in scope, without reading their values. |
| `get_variables_values` | Values of local, global, or all variables of the active frame, or of up to 50 named variables. With a `frameId` from `get_call_stack`: the variables of that frame, without changing the active editor frame. |
| `evaluate_expression` | Evaluates an expression in the current frame. A struct, array or pointer shows its fields below the result, one level deep, or up to three with `depth`. |
| `get_call_stack`, `get_threads` | Full call stack with frame IDs, and the thread list. With RTOS-aware GDB servers (pyOCD `--rtos`, J-Link plugin) the threads are the FreeRTOS, RTX, or ThreadX tasks. |

### Cortex-M

| Tool | Description |
|------|-------------|
| `read_memory` | Reads a range of bytes (up to 4096) from the target as hex, ASCII, or both, at an address or at a C expression for one (`&buffer`). |
| `read_core_registers` | Reads R0–R15, xPSR, MSP, PSP, CONTROL, FAULTMASK, BASEPRI, and PRIMASK. |
| `read_peripheral_register` | Reads and decodes a peripheral register, or all registers of a peripheral, using the CMSIS-SVD description of the device (read by a built-in SVD parser). |
| `diagnose_fault` | One-call fault triage: CFSR, HFSR, DFSR, AFSR, BFAR and MMFAR decoded bit by bit, the stacked exception frame (faulting PC and its caller), the top frames, the faulting address resolved against the SVD, and up to three ranked hypotheses each with the next tool call. |
| `lookup_peripheral` | Answers from the SVD without touching the target, with or without a session: the peripheral list, a peripheral's register map, which peripheral and register sit at an address (resolve a BFAR), or with `register` one register: address, access, reset value, bit fields with enumerated values — which bit is the clock enable, before reading anything. |
| `read_cycle_counter` | Reads the DWT cycle counter for cycle-accurate timing between two stops. Enables the counter on first use and reports cores without one. |
| `flash` | Programs the Flash with `pyocd load --cbuild-run` outside a debug session and returns bytes programmed or the structured pyOCD error. Uses the pyOCD bundled with the Arm CMSIS Debugger; refused while a debug session or a CMSIS Run task holds the probe. |
| `get_device_info` | Returns device, probe, processor, GDB server, ports, and the `*.cbuild-run.yml` of the session. |

### Serial ports

| Tool | Description |
|------|-------------|
| `serial_list_ports` | Lists the serial ports with the bundled `serialport` package: path, friendly name (Windows), manufacturer, serial number and VID:PID. Its last line is the state of the port the window owns: open with its buffered bytes and holder, or closed, with the reason after a release. |
| `serial_capture` | Shows what the board prints, in one call: opens the port, sends `write` if given, reads until the regex `until` matches or `durationMs` (up to 60 s) runs out, and closes the port again, also when something fails. Answers with at most 16 kB, the first and the last 8 kB, why it stopped and how long it took. Refused with `PORT_HELD` while the window holds a port or another program holds this one. It does not reset the target. |
| `serial_open`, `serial_close`, `serial_write`, `serial_read` | Owns a serial connection from the MCP server, one port per window. Use these when no Serial Monitor session holds the same port; if another program holds it, `serial_open` fails with `PORT_HELD`. `serial_read` returns what the port received and empties that buffer unless `consume` is false. When the adapter is unplugged the port is released: `serial_list_ports`, `serial_read` and `serial_write` say so and when, and the bytes received before stay readable. |

A port an agent opened is not held forever. On Windows a COM port has a single holder, so a port the agent forgot would keep the Serial Monitor out. The port is released after `serial.idleCloseSeconds` (300 s) without a serial tool call, and when the agent's MCP session ends: when the client disconnects, or after 30 minutes without a request. `serial_open` takes `releaseOn` to change that: `debug-session-end` releases the port when the debug session in the window ends instead of after idle time, `manual` keeps it until `serial_close`, for soak tests. After a release, `serial_read` returns the bytes received before with the reason, and `serial_write` fails with `PORT_CLOSED`.

While an agent holds a port, the status bar shows **Serial: COM7 (agent)**. Its tooltip gives the baud rate, since when, the agent's session and when the port will be released; a click releases it at once (**Release Serial Port**). `get_session_status` tells the agent the same, and `flash` and `cmsis_action load`, `erase` and `load_and_run` remind it that the probe's virtual COM port may re-enumerate while the target is programmed.

### Documentation (on by default — `cmsis-developer-assistant.packDocs.enabled`)

Page-cited answers from the documentation of the current csolution target: the reference manuals, datasheets, errata and board manuals its DFP/BSP ship or link, the Arm documents for the device's core (architecture reference manual, ADIv5/ADIv6, CoreSight and core TRMs), the shipped Cortex-M core-peripheral SVDs, and your own PDFs. PDFs are extracted with the bundled pdf.js (or `pdftotext` from poppler when `packDocs.extractor` says so) and indexed on first use; the text stays in the extension's global storage. The `cmsis-pack-docs` procedure of the knowledge index (`proc-cmsis-pack-docs`) teaches the workflow.

| Tool | Description |
|------|-------------|
| `list_target_docs` | Lists the target's documents with ids and their state (indexed, not yet, web link, missing). Resolves the target from `*.cbuild-run.yml`; `pack` + `device` when there is no build. |
| `search_target_docs` | Searches the documents page by page for register names, bit names, addresses or quoted phrases; returns ranked pages with section and snippet. |
| `read_doc_pages` | Reads pages of a document by id (`"519"`, `"519-521"`); cite as `<id> <edition> p.<n>`. |
| `fetch_doc` | Downloads a web-linked document (an arm.com book or Arm document id such as `ddi0553`, or a direct PDF URL) into the cache and indexes it — the only call that downloads. |
| `get_peripheral_docs` | A dossier for one peripheral instance (`USART1`, `TIM2`): registers from the SVD, the manual chapters and per-register pages, the RCC clock-enable/reset bits, interrupt vectors, errata mentions — all page-cited. |

Documents the packs do not ship are added to the target's documents, kept by the document service in `~/.cmsis/` (the inventory `docs.yml` and the copies under `docs/`, the folder CMSIS Solution's document manager uses, so the CMSIS view and the agent see the same documents): **Import Document for Current Target**, or **+** in **Target Documents**, takes a file or a URL for the device, the board, a core, a pack, a vendor or every target, for you or for the project. The workspace folders `.agent-artifacts/docs/` and `docs/` (`packDocs.workspaceDocDirs`) stay a place to drop project-specific PDFs. With a CMSIS Solution release after 1.72.0, the documents of its CMSIS view (`~/.cmsis/docs.yml`) are a further source: what you add there with **Add Document** or **Import Document** is listed and searched for the device or board you added it to, a manual you downloaded there with **Download Document** is read from that copy instead of being downloaded again, and a download that failed there is listed with its reason and the view's action that resolves it. The document service writes that file too, in CMSIS Solution's layout: the documents you add here, the path of a copy `fetch_doc` downloaded (so the CMSIS view shows it as downloaded), and, for a document the agent could not download, the reason and your action as its error, which the view shows until a copy exists. What the file has no field for is kept beside it in `~/.cmsis/docs.xtra.yml`. The search index lies in `~/.cmsis/docs/` too: beside the copy of a document, where it goes with the copy when you remove the document, in either view, and for a PDF of a pack or of your project in a folder of its name there (a pack's book under `<Vendor>/<device or board>/`, other pack PDFs under `packs/`, your project's under `projects/`), so nothing is written into a pack or a project. The user documents folder of earlier versions (`~/.cmsis-pack-docs/user`, setting `packDocs.userDocsDir`) is retired: the documentation tools no longer read it, and nothing moves it. When it still holds PDFs, the extension says so once, with a button that shows the folder: add the documents you still need to a target with **Add Document** or **Import Document for Current Target**, then delete the folder. The PDFs `fetch_doc` downloaded with an earlier version move into the document service by themselves, once. **Open Pack Docs Panel** shows the resolved target, its documents and index state, the SVD peripherals and the page store, and runs the tools in place. Third-party parts on the board — sensors, ADCs, codecs — take the same routes: add the datasheet, drop it into `docs/`, or let the agent `fetch_doc` its URL; the agent is told to start any part-number lookup at `list_target_docs` and never to read a PDF directly.

**Target Documents** in the Explorer shows the current target's documents in one tree: the packs', the Arm documents, the CMSIS view's, the ones you or the project added, and the workspace folders, each with its state. A document the agent asked for and could not get carries a warning, and the view's badge counts them. Right-click a document: **Download**, **Open the Vendor Page**, **Import a File for This Document…** (the PDF you downloaded by hand, for example behind a vendor login), **Remove** (for documents you or the project added). **+** adds a document. Downloads and the documents you add are kept by the extension's document service, a prototype of what CMSIS Solution is asked to provide; the search index is the extension's either way. A project's documents live in `.cmsis/docs.yml` next to the csolution: commit it with the files it names; each machine keeps its own copies of web documents.

### Build artefacts (on by default — `cmsis-developer-assistant.buildInfo.enabled`)

Deterministic reads of the current target's build output — no debug session needed.

| Tool | Description |
|------|-------------|
| `list_build_artifacts` | Compiler, ELF/AXF, map, hex, newest build log, sizes and times, and the device memory regions from `*.cbuild-run.yml`. |
| `get_memory_usage` | Flash/RAM usage per region from the ELF and linker map, the largest symbols and the heaviest objects and libraries. |
| `lookup_symbol` | A symbol of the linked image by name — address, size, section, defining object — or the symbol, section and region that contain an address (a fault PC or LR). With the source tools on, the answer names the `source_find` call that says where the symbol is written. |
| `get_section_layout` | LOAD segments and allocated sections with address, size, region and the largest contributing objects. |
| `get_build_diagnostics` | Errors and warnings of the newest build log (GCC/Clang/armclang/armlink/CMake/ninja/cbuild) with `file:line` and the final status. |

### Knowledge (always on)

The CMSIS procedures, rules, concepts and the causes and fixes of tool messages, from the core index the extension ships (`resources/knowledge/core.db`), the `.knowledge/knowledge.db` of the installed packs and a workspace folder's `.cmsis/knowledge.db`. See [Agent Skills](#agent-skills) for the procedures and [How It Works](#how-it-works) for the scoping.

A project adds its own knowledge as Markdown files in `.cmsis/units/` of the workspace folder, one unit per file, in the unit format of a pack's knowledge (`cmsis-knowledge`, format 2: frontmatter with `id`, `type`, `title`, `summary`, `status`, optional `applies_to`, relations and `symptoms`, then the text). The extension builds `.cmsis/knowledge.db` from them: when the index is missing or older than the units, a notification offers **Build Index**; the command **Build Workspace Knowledge Index** does it at any time. The units hold for every project their `applies_to` fits, not only for one pack's users. `cmsis-knowledge build --workspace` writes the same index outside VS Code, for CI.

| Tool | Description |
|------|-------------|
| `knowledge_search` | Searches the index by summaries, filtered by the active target; an exact error text can find its troubleshooting unit. Returns ids and summaries only. Units without a recorded cause or other substantive text are omitted by default; the reply says when an exact message is known but has no cause or fix yet. |
| `knowledge_get` | The full unit of an id, never clipped, and the files it ships (templates, scripts). A unit that has read links says so, with the count for each relation. |
| `knowledge_expand` | One hop from a unit or entity: what it requires, refines, constrains, produces, consumes, references, runs or applies to (`applies_to`); and the links read from the texts: `details` (the general text it details), `builds_on`, `uses` (the tool it tells you to run), `about` (the board, device, pack, API or tool it is about), `see_also`, `example`. No unit states a read link: a model read it out of the text, and a quote from the text backs it. The stated relations are listed first. A list of more than 40 names every relation with its count; with `relation`, a read link shows its quote. |

### Source browsing (experimental, off by default — `cmsis-developer-assistant.sourceBrowsing.enabled`)

Where a C or C++ symbol is declared, defined, used and called, asked of the clangd that the editor runs for the solution: the same index that IntelliSense uses, built with the compile commands of the context CMSIS Solution set up. An agent uses these instead of searching the workspace and the pack folders for a name.

| Tool | Description |
|------|-------------|
| `source_find` | What a symbol is: kind, signature or type, size, documentation comment, for a macro its definition and expansion; where it is declared and defined; its id; and what `source_get` returns for it, with counts. Takes a name; or a file and a line (with a name) for a symbol used there, which a macro or a local variable needs; or a file alone for its outline. |
| `source_get` | One answer about a symbol, by its id or a unique name: `definition` (the source text), `references`, `callers`, `callees` (with `depth` up to 3), `supertypes`, `subtypes` or `implementations`. Every entry is `file:line` with the source line. |

What it needs is what IntelliSense needs, and none of it is installed or configured by these tools:

- the clangd extension, which the Keil Studio Pack installs, with a clangd language server. The clangd extension finds one on the `PATH` or offers to download it (_clangd: Download language server_);
- a loaded solution, so that CMSIS Solution has written the compile database and pointed clangd at it (`cmsis-csolution.generateClangSetup`, on by default). No build is needed.

When one of these is missing, the tool's answer says which and whose step it is. Limits: clangd serves one project of a solution at a time, the one CMSIS Solution set up for it, and the first line of every answer names it; symbols of assembler files are not indexed (`lookup_symbol` reads them from the image); clangd's own error list is not offered, the compiler's is in `get_build_diagnostics`.

### Session health

| Tool | Description |
|------|-------------|
| `get_session_status` | Classifies the session as `no-session`, `initializing`, `running`, `stopped`, or `unresponsive`, with a hint for each state, counts the errors recorded since the agent last looked, names the solution that is active in the window, its active target set and the target sets it declares (any of which `cmsis_action` takes as `target`), and the serial port the window holds or why it was released. Never throws. |
| `get_recent_problems` | The problem journal of the window the session drives: failed debug-adapter requests (including those of breakpoints set in the editor while the target runs), GDB-server errors, failed CMSIS tasks and build errors with file and line, Problems-panel errors, the extension's notifications, serial ports that went away. One line per record with number, severity, source, code and next step; `sinceSeq`, `sources`, `minSeverity` and `limit` narrow it. |
| `check_target_connection` | Low-cost liveness check of the debug adapter and probe. |
| `get_debug_instructions` | Returns the debugging guide for agents that cannot read MCP resources: a short overview with the topic list by default, or one section with `topic` (`bootstrap`, `session`, `target`, `cmsis-action`, `flash`, `breakpoints`, `inspection`, `faults`, `troubleshooting`; `build`, the name before 2.7.0, serves `cmsis-action`). |
| `list_debug_windows`, `select_debug_window` | Shows the VS Code windows the server can reach, with the router and the default target marked and the calls busy in each, and pins one for this session. In a routed session, `cmsis_action`, `flash`, `reset`, `serial_open` and `serial_capture` also take `window`, a pid or a path inside the window's workspace, and select it for later calls unless the session is pinned. `knowledge_search` takes `window` only to scope that search to the chosen window's project; it leaves the session's target and pin unchanged. |

### MCP resources

- `cmsis-developer-assistant://docs/debug_instructions` — general debugging workflow guide.
- `cmsis-developer-assistant://docs/cmsis-embedded-guide` — Cortex-M debugging knowledge: fault decode recipes, memory map, key system registers, RTOS tips.
- `cmsis-developer-assistant://docs/troubleshooting/embedded` — embedded-specific troubleshooting.
- `cmsis-developer-assistant://docs/troubleshooting/<language>` — troubleshooting for `python` and `cpp` (C and C++).

### Reading results

- A failed call is marked `isError`, and its text starts with the error code in brackets, such as `[NO_SESSION]`, `[TARGET_RUNNING]`, `[TIMEOUT]`, `[PROBE_BUSY]` or `[NO_WORKSPACE]`. The line after the message is the hint: the next call to make.
- `structuredContent` carries the same as fields: `status` (`error`), `error_code`, `message` and `hint`, plus details such as the candidate windows of `AMBIGUOUS_WINDOW`.
- A `structuredContent.status` of `timeout` (a wait ran out; the target still runs) or `running` (a build or attach goes on in the background) is not a failure, and such a result is not marked `isError`.
- A result without `isError` whose status is absent or `ok` is a plain success.
- A failure or a timeout can carry `structuredContent.problems`: up to five records of what the debug adapter, the GDB server or a task reported during the call, each with its code and next step, also listed under "Recent problems:" in the text. When errors were recorded in the window since the agent last looked — a breakpoint the user set in the editor while the target ran, a build started from the CMSIS panel — the next successful result says so once and names the `get_recent_problems` call that lists them.

### Behavior the agent can rely on

- **Waits are bounded.** Requests to the debug adapter have deadlines, and a stalled request fails with a `HardwareTimeoutError`. A tool's `timeoutMs` bounds the wait that tool supports; it does not mean background work has stopped. Long CMSIS jobs can continue after a call returns `running`.
- **Inspection tools report the real state.** If the target is running, the call returns a `TARGET_RUNNING` error whose hint names the recovery (`pause_execution`, or a breakpoint and `wait_for_stop`) instead of a misleading "no debug session".
- **Motion tools explain overshoots.** When a step does not stop in time, the tool tries a recovery pause and reports the location if the target stops. It skips that pause on an Arm FVP, whose running model stops only at a breakpoint. A `continue_execution` whose wait runs out leaves the target running and answers `running`; the reply names `wait_for_stop` or, where supported, `pause_execution`.
- **`reset` never claims a reset that did not happen.** The program counter is checked against the reset vector; an unverified reset is reported as such, together with the replies of the debug adapter.
- **Calls never run against the wrong board.** With two windows debugging at once, routing fails with the list of candidates instead of guessing, because memory read from the wrong target looks exactly like a firmware bug.
- **Credential-shaped values are withheld** from variable reads and `evaluate_expression` (configurable). Numeric scalars and raw target reads (memory, core and peripheral registers, GDB commands) are never withheld, so the firmware state stays readable.

## Agent Skills

Skills are `SKILL.md` workflows in the [Agent Skills](https://agentskills.io/) format that an agent loads when a task matches their description. The extension installs one: **`cmsis-help`**, the entry point and health check. It reads the session state, the debug windows and the recent problems with the read-only tools, reports them in five lines, and names the `get_debug_instructions` topic or the knowledge procedure that fits the task. It is the entry point for host-side work too. With a solution open in VS Code, the agent builds, refreshes and activates the tools environment through `cmsis_action` in that window, also after changing the compiler, so you see the progress and the diagnostics there; `cbuild` in the agent's own shell could pick another CMSIS-Toolbox from PATH and shows you nothing. Ask the agent `/cmsis-help`, or let it invoke the skill by itself before a CMSIS task or when firmware misbehaves. The skill is copied into the directories your agents read, for this user, so that every workspace has it:

| Directory | Read by |
|-----------|---------|
| `~/.agents/skills/` | Agents that discover the shared Agent Skills location; support depends on the client and its version. |
| `~/.claude/skills/` | Claude Code (only when a `~/.claude` directory exists; `CLAUDE_CONFIG_DIR` is honoured) |
| `$COPILOT_HOME/skills/` | GitHub Copilot CLI, only when `COPILOT_HOME` is set (it then ignores `~/.agents/skills`) |

The skill is installed at every activation and again when **CMSIS Developer Assistant: Configure Agent** registers the agents; there is nothing to select. Every directory the extension writes carries a `.cmsis-developer-assistant.json` marker, and only a directory with that marker is ever replaced or removed. The same sync sweeps the roots: the skills earlier releases installed — `cmsis-bootstrap`, `cmsis-project` and its members, `add-board-layer`, `cmsis-debug-live`, `cmsis-pack-docs`, `create-csolution-github-action` and the hidden hand-over skills — are removed at the first activation of 2.7.0, while a skill you installed yourself is never overwritten or removed, even if it shares a name. Releases before 2.5.15 could also install a selection into a workspace folder (`.agents/skills`, `.claude/skills` next to your sources); such copies are swept too, and nothing is written there any more.

### Where the procedures are

The CMSIS procedures that were skills in earlier releases are units of the knowledge index the extension ships (`resources/knowledge/core.db`), built from the procedure sources of the knowledge base (`sources/cda-procedures`) and from [Open-CMSIS-Pack/cmsis-skills](https://github.com/Open-CMSIS-Pack/cmsis-skills), which the knowledge-base build fetches directly. Each has the id `proc-` plus the former skill name:

- **`proc-cmsis-bootstrap`** — from an empty VS Code window to a CMSIS solution that builds and debugs: it finds out what is missing, asks for board, folder, compiler and probe, and hands over to the project procedures and `cmsis_action open_solution`. **`proc-start-cmsis-project`** writes the first solution.
- **The project procedures** from cmsis-skills — `proc-check-cmsis-environment`, `proc-identify-cmsis-board-support`, `proc-add-cmsis-target`, `proc-identify-cmsis-board-layer`, `proc-check-zephyr-environment`, `proc-identify-zephyr-board`, `proc-start-zephyr-project` — and **`proc-cmsis-debugger-setup`** (set the debug adapter of a csolution target, let the CMSIS Solution extension write `launch.json`, and verify Load & Debug on the target): the members of the former `/cmsis-project`. **`proc-configure-cmsis-gitignore`** writes or merges the `.gitignore` of a CMSIS project. The unit `route-project` says which fits a task and in which order.
- **`proc-add-board-layer`** — add a board layer to an existing csolution: read the packs and the csolution first, ask only the open decisions (layer strategy, probe, STDIO transport, memory), then reuse the BSP layer, integrate the DFP's configuration generator, or write a minimal bare-metal layer, and build to green. Hardware facts come from the pack documentation with page cites.
- **`proc-cmsis-debug-live`** — the live Cortex-M debugging workflow for the tools of this extension; when a session will not start, connect or program, **`proc-debugger-troubleshooting`** takes over. **`proc-fvp-debug-setup`** makes Run and Debug work against an Arm FVP model through its GDBServer plugin, with a model shim and, on macOS, a Docker image. `route-debug` orders them.
- **`proc-cmsis-pack-docs`** — look things up in the target's documentation through the documentation tools: `list_target_docs` → `search_target_docs` → `read_doc_pages`, `fetch_doc` for web-linked and Arm documents, `get_peripheral_docs` for one peripheral, and the citation convention.
- **`proc-create-csolution-github-action`** (from cmsis-skills, DevOps) — write a GitHub Actions workflow that builds the solution's targets and optionally tests the FVP targets.
- **The bring-up, debug-description, pack, Ethos-U and CMSIS-Stream procedures** of cmsis-skills — debug-access and trace knowledge records, debug descriptions, debug and trace sequences and debug variables for a PDSC file or a cbuild-run file, Ethos-U variant evaluation, CMSIS-Stream components — for authors of CMSIS-Pack content and of debug setups; `route-bring-up`, `route-debug-description` and `route-pack` lead to them. These categories are not vendored under `skills/`; they can still be installed from the cmsis-skills repository by hand as skills.

The agent reaches a procedure with `knowledge_search`, given the task in a few words or the exact text of an error message, then `knowledge_get` with the id for the whole unit, and `knowledge_expand` for the units and entities one relates to. The server instructions say so first ("Knowledge first"), `cmsis-help` names the procedure for a task, and clients that do not load the skill get the same guidance from `get_debug_instructions`. A unit's templates and scripts (the starter `vcpkg-configuration.json` of the bootstrap, the FVP model shim) are files of the unit that `knowledge_get` lists and returns. Software packs ship their own units in `.knowledge/` and a workspace folder in `.cmsis/knowledge.db`; both are read next to the core index, and the units of a pack apply only in projects that use it. **CMSIS Developer Assistant: Open Knowledge Browser** shows every unit of the index with its text, files and relations.

## Tool rules in your agents' rule files

Agents tend to reach for `pyocd`, `gdb`, `cbuild` or `pip install pyocd` in a shell instead of the MCP tools, which fights the running debug session for the probe. The server instructions and the `cmsis-help` skill therefore start with a short list of tool rules. Skill text can get lost when an agent compacts its context; a rule file is loaded in every session. So step 2 of **Configure Agent** offers to add the same rules to the files your agents read.

The rules say what they cover: Arm Cortex-M targets of the CMSIS Debugger, that is `gdbtarget` launch configurations and CMSIS solutions. A user-level rule file is read in every project, so the rules also say that a host program or a board of another toolchain is not covered and the agent's usual tools apply there: `gdb` on a host binary, OpenOCD for a board the CMSIS Debugger does not serve. The block holds only that scope and the bans; what a tool reply says at the moment it matters (pause a running target, which window holds the session, the setting that enables a tool group) is in the server instructions and the replies instead. Where the rules allow `cbuild`, `csolution` or `cpackget` in a shell (you asked for it, or a procedure names it), they send the agent to the environment of the solution's `.cmsis/tools-environment.yml`, or, before a solution exists, to the one the knowledge procedure `proc-check-cmsis-environment` reports: an agent's shell does not get the tools VS Code activated, and the first `cbuild` on its `PATH` can belong to an older installation whose errors read like errors in the project.

| Agent | This user (preselected) | This workspace |
|-------|-------------------------|----------------|
| Claude Code | `~/.claude/CLAUDE.md` (`CLAUDE_CONFIG_DIR` is honoured) | the project's `CLAUDE.md`; `AGENTS.md` when it has none, because a new `CLAUDE.md` would hide the project's `AGENTS.md` from Claude Code |
| Codex | `~/.codex/AGENTS.md` (`CODEX_HOME`; a non-empty `AGENTS.override.md` wins, as in Codex) | `AGENTS.md` |
| GitHub Copilot CLI | `~/.copilot/copilot-instructions.md` (`COPILOT_HOME`) | `AGENTS.md` |
| Antigravity | `~/.gemini/AGENTS.md` | `AGENTS.md` |
| Gemini CLI | `~/.gemini/GEMINI.md` (`GEMINI_CLI_HOME` stands for the home directory) | `GEMINI.md` |
| Kimi Code | `~/.kimi-code/AGENTS.md` (`KIMI_CODE_HOME`) | `AGENTS.md` |
| Kilo Code | `~/.config/kilo/AGENTS.md` (`XDG_CONFIG_HOME`; `$KILO_CONFIG_DIR/AGENTS.md` when it exists; `~/.claude/CLAUDE.md` while Kilo has no file of its own and reads that one) | `AGENTS.md`; `AGENT.md` or `CLAUDE.md` when the project has one of them and no `AGENTS.md`, because Kilo reads only the first |
| VS Code Copilot Chat | — | `AGENTS.md` (`.github/copilot-instructions.md` when `chat.useAgentsMdFile` is off) |
| Cursor | — | `.cursor/rules/cmsis-developer-assistant.mdc` (`alwaysApply: true`) |
| Cline | — | `.clinerules/cmsis-developer-assistant.md` |
| Roo Code | — | `.roo/rules/cmsis-developer-assistant.md`, or `.roorules` when the project uses that file |

The step lists the files of the agents you set up in step 1, of the agents that have the server registered already, and of Copilot Chat. A file several agents read, such as a workspace `AGENTS.md`, is listed and written once. The user-level files are preselected: the MCP registration is per user too, and a workspace file ends up in the repository, where colleagues without this extension read it as well. Each change opens a diff of the file as it is against the file with the rules, and a dialog; nothing is written unless you choose **Write**.

The rules go between `<!-- cmsis-developer-assistant:rules:begin -->` and `<!-- cmsis-developer-assistant:rules:end -->`, with a comment saying who manages them; nothing else in the file changes, line endings included. To take the rules out, run the command again and uncheck the file, then choose **Remove**: the file is back to what it was, and a file that was created for the rules is deleted. When a new release of the extension changes the rules, activation asks once whether to review the update of the blocks it wrote: **Review** shows each file as a diff and writes it only when you choose **Write**; **Not Now** leaves the files as they are, and **Configure Agent** offers the update again. Activation never adds a block to a file. Set `cmsis-developer-assistant.agentRules.install` to `never` to skip the step and leave every rule file alone. Claude Desktop has no rule file and relies on the server instructions. Kimi Code is the other way round: it does not pass the server instructions to its model, so its rule file is the only way the rules reach it.

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `cmsis-developer-assistant.agentRules.install` | `"ask"` | `ask`: step 2 of the setup offers to add the tool rules to your agents' rule files, each change previewed, and activation keeps blocks written earlier current. `never`: the step is skipped and no rule file is touched. See [Tool rules](#tool-rules-in-your-agents-rule-files). |
| `cmsis-developer-assistant.serverPort` | `3001` | Port of the MCP server. One window binds it and routes to the others. Changing the port requires a window reload; the extension offers to reload. |
| `cmsis-developer-assistant.timeoutInSeconds` | `180` | Timeout for debugging operations such as starting a session. |
| `cmsis-developer-assistant.dapRequestTimeoutMs` | `10000` | Per-request timeout for traffic to the debug adapter and probe. Increase for slow targets or large memory reads. |
| `cmsis-developer-assistant.memoryReadTimeoutMs` | `30000` | Overall timeout for a single `read_memory` or `read_core_registers` call. |
| `cmsis-developer-assistant.redactSecrets` | `true` | Withholds variable and expression values that look like credentials. |
| `cmsis-developer-assistant.build.diagnosticRerun` | `true` | After a failed CMSIS build, re-run `cbuild` once with `--log` (no pack download, no RTE update, no clean; incremental, at most 30 min, stopped when another build starts or by `cmsis_action stop_build`; a re-run cut off at that limit or by `stop_build` says so and reports only what it printed before the stop) so that the `cmsis_action build` result shows the error lines with file and line. The same re-run checks a build that exited 0 without rewriting its image, because CMSIS Solution reports exit 0 for failed builds too. The log goes to `out/cmsis-developer-assistant/build-diagnostic.log` next to the solution. Off: the result still shows what csolution recorded in `cbuild-idx.yml`, and such a build is reported as not confirmed. Not used with a CMSIS Solution that hands out the exit code and output it captured for a build (`getBuildResult` of its API version 3, in no release yet): the result is then the build's own, a successful build lists the warnings of its output, and the output is kept as `out/cmsis-developer-assistant/build-<target set>.log`. Window scope, applies to the next build. |
| `cmsis-developer-assistant.serial.enabled` | `true` | Offer the `serial_*` tools to agents. Off drops the six serial tools from the tool list every agent turn carries; needs a window reload. |
| `cmsis-developer-assistant.serial.idleCloseSeconds` | `300` | Release a serial port an agent opened after this many seconds without a serial tool call, so the Serial Monitor or a terminal can have it again; bytes from the board do not count as use. `0` turns the idle release off. Window scope, read at each `serial_open`. |
| `cmsis-developer-assistant.packDocs.enabled` | `true` | Offer the five documentation tools to agents; off drops them from the tool list every agent turn carries; window reload. `packDocs.extractor` (`auto` = the bundled pdf.js; `pdftotext` for poppler's `-layout` text), `packDocs.pdftotextPath`, `packDocs.maxPdfMb` (150), `packDocs.includeUnlisted` (true), `packDocs.workspaceDocDirs` (`.agent-artifacts/docs`, `docs`), `packDocs.userDocsDir` (the retired user documents folder, no longer read: where the one-time notice looks for leftover PDFs), `packDocs.documentService` (`auto`: CMSIS Solution's document service when it offers one, else the one built into this extension; `emulated`) and `packDocs.inventoryRequests` (false: also write the agent's failed requests into CMSIS Solution's `~/.cmsis/docs.yml`) tune them and apply live. |
| `cmsis-developer-assistant.buildInfo.enabled` | `true` | Offer the five build-artefact tools to agents; off drops them from the tool list every agent turn carries; window reload. `buildInfo.maxSymbols` (20) and `buildInfo.logGlobs` (`**/out/**/*.log`, `**/build*.log`) tune them. |
| `cmsis-developer-assistant.sourceBrowsing.enabled` | `false` | **Experimental**, and therefore off by default. Offer the two source-browsing tools, `source_find` and `source_get`, which answer from the clangd the editor runs; nothing is installed or configured by them. Needs a window reload. |
| `cmsis-developer-assistant.knowledge.indexPath` | `""` | Replace the bundled core index with a knowledge database, for testing a rebuilt index. Empty uses `resources/knowledge/core.db`; accepts an absolute path, a path starting with `~`, or one relative to the first workspace folder. Read on every call; pack and workspace indexes are still added. |
| `cmsis-developer-assistant.knowledge.includeIncomplete` | `false` | Also return knowledge units whose text is still a placeholder, such as an error message without a recorded cause. Off omits them from `knowledge_search`; a build result never recommends an incomplete unit. Read on every call. |
| `cmsis-developer-assistant.telemetry.jsonlPath` | `""` | Append one JSON line per MCP tool call — name, bytes in/out, duration, outcome; never arguments or results — to this file for offline analysis. Off when empty; `get_session_status` and the `cmsis-developer-assistant://stats` resource always show the in-memory statistics. |

### Networking and multiple windows

The MCP server binds to **`127.0.0.1` only** and rejects requests whose `Host` or `Origin` is not a loopback address. It has no authentication and can program, erase, and read the attached hardware, so it must never be exposed to a network. VS Code Remote SSH, WSL, and Codespaces forward `localhost`, so these setups work unchanged.

Several VS Code windows are supported. One window binds `serverPort` and becomes the _router_; every other window runs a token-protected loopback control server and publishes itself to a shared registry. The router forwards each tool call to the window that owns the target, so agents that read a single global configuration (Claude Code, Codex, Copilot CLI) reach every window through one URL. When the router window closes, another window takes over within about ten seconds. It answers the agents' old session ids with 404, which tells an MCP client to open a new session.

The target window of a call is chosen in this order:

1. The `window` argument of `cmsis_action`, `flash`, `reset`, `serial_open` or `serial_capture`: a process id, or a path inside the window's workspace. (`knowledge_search` takes it too, to search with that window's project context without changing the target.) The agent's later calls follow it.
2. The file path the tool has (`add_breakpoint`, `start_debugging`).
3. The window the agent pinned with `select_debug_window`.
4. The window the agent's session used last.
5. The **default target** you chose in **Select Target Window**. Choosing it moves every agent session that is not pinned.
6. The one window with an active debug session, then the one window.

When none of these decides, for example with two windows debugging or two idle ones, the call fails and names every window, and the agent asks you or pins one itself.

Every window shows the robot icon followed by **R** (router) or **W** (worker) in the status bar, with **· default** on the default target and a spinner while an agent call runs in it. Its tooltip names the MCP endpoint, the default target under **Default target windows:** and the last agent call; in the router window it also lists the agent sessions with the window each one drives and why. A click on the item opens **Select Target Window**, which saves your choice for every window. It survives a reload of the chosen window, since the window is found again by its folder. Hide the item from the status bar's context menu (**CMSIS Developer Assistant**) if you do not need it.

A call that hangs in a window ends in time. When a call does not finish, for example because a picker or dialog in that window waits for you, the window tells the agent `WORKER_TIMEOUT` shortly before the router would give up. The call keeps running there: its status-bar item turns to the warning background until the call ends, and when the call can wait for you (`start_debugging`, `restart_debugging`, `cmsis_action`) the window also shows a warning. A call that waits for the debug adapter or GDB shows none, since there is nothing for you to answer. A window whose extension host is blocked, or that was closed, fails a health check within seconds, and the agent gets `WINDOW_UNREACHABLE` instead of waiting minutes. When the router window itself stops responding, it keeps the port and no other window can take over; the other windows then show a warning that names it. Reload or close that window, and another window takes over automatically.

### Manual agent registration

The popup described in [Connecting an AI agent](#connecting-an-ai-agent) writes these entries for you. If you prefer to do it by hand, the server is reachable at `http://localhost:3001/mcp` (replace the port if you changed `serverPort`).

**GitHub Copilot** (`settings.json`):

```json
{
  "mcp": {
    "servers": {
      "cmsis-developer-assistant": {
        "type": "http",
        "url": "http://localhost:3001/mcp"
      }
    }
  }
}
```

**Cline, Roo Code** (MCP settings):

```json
{
  "mcpServers": {
    "cmsis-developer-assistant": {
      "type": "streamableHttp",
      "url": "http://localhost:3001/mcp"
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in one project):

```json
{
  "mcpServers": {
    "cmsis-developer-assistant": {
      "url": "http://localhost:3001/mcp"
    }
  }
}
```

**Kimi Code** (`~/.kimi-code/mcp.json`, or `$KIMI_CODE_HOME/mcp.json`; the CLI and the VS Code extension share it). Kimi Code ends a tool call after 60 s unless `toolTimeoutMs` says otherwise, and builds, loads and the `flash` tool may take up to 600 s:

```json
{
  "mcpServers": {
    "cmsis-developer-assistant": {
      "url": "http://localhost:3001/mcp",
      "toolTimeoutMs": 630000
    }
  }
}
```

**Gemini CLI** (`~/.gemini/settings.json`, or `$GEMINI_CLI_HOME/.gemini/settings.json`). Gemini CLI ends a tool call after 600 s unless `timeout` says otherwise, and a 600 s build needs a moment more:

```json
{
  "mcpServers": {
    "cmsis-developer-assistant": {
      "httpUrl": "http://localhost:3001/mcp",
      "timeout": 630000
    }
  }
}
```

**Kilo Code** (`~/.config/kilo/kilo.jsonc`; the VS Code extension and the Kilo CLI share it). Kilo Code ends a tool call after 60 s unless `timeout` says otherwise; its servers sit under `mcp`:

```json
{
  "mcp": {
    "cmsis-developer-assistant": {
      "type": "remote",
      "url": "http://localhost:3001/mcp",
      "enabled": true,
      "oauth": false,
      "timeout": 630000
    }
  }
}
```

**Claude Code** (terminal):

```sh
claude mcp add --transport http --scope user cmsis-developer-assistant http://localhost:3001/mcp
```

**Claude Desktop** only supports stdio servers, so it gets an `mcp-remote` bridge (requires Node.js with `npx` on the `PATH`) in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "cmsis-developer-assistant": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3001/mcp"]
    }
  }
}
```

## Other Languages

Besides Cortex-M targets, the extension starts and controls debug sessions for other languages through their VS Code debug extensions. Without a `launch.json`, a default configuration is synthesized from the file extension.

| Language | Extension |
|----------|-----------|
| Python | [Python](https://marketplace.visualstudio.com/items?itemName=ms-python.python) |
| JavaScript/TypeScript | Built-in / [JavaScript Debugger](https://marketplace.visualstudio.com/items?itemName=ms-vscode.js-debug) |
| Java | [Extension Pack for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-java-pack) |
| C/C++ | [C/C++](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) |
| C#/.NET | [C#](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) |
| Go | [Go](https://marketplace.visualstudio.com/items?itemName=golang.Go) |
| Rust | [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) |
| PHP | [PHP Debug](https://marketplace.visualstudio.com/items?itemName=xdebug.php-debug) |
| Ruby | [Ruby](https://marketplace.visualstudio.com/items?itemName=rebornix.ruby) |

## How It Works

![CMSIS Developer Assistant 2.7 architecture, including the knowledge system](../assets/architecture.png)

The diagram source is [assets/architecture.mmd](../assets/architecture.mmd) (Mermaid; `npm run diagram` re-renders it). The extension speaks to the debugger through the VS Code debug API and the Debug Adapter Protocol (DAP). It adds nothing on the target side: pyOCD or the J-Link GDB server, GDB, and the debug adapter are the same components that the Arm CMSIS Debugger uses interactively. A named `launch.json` configuration is passed to `vscode.debug.startDebugging()` unchanged, so whatever the CMSIS Solution extension generates is what the agent launches.

One window owns the MCP port and forwards each tool call over a token-protected loopback channel to the window that owns the workspace, so an agent has one URL however many windows are open. The documentation tools follow the same path: in the window that owns the project, the PDFs the target's packs ship (from `CMSIS_PACK_ROOT`), the user's own datasheets and the workspace `docs/` folder are extracted with the bundled pdf.js into a page store in the extension's global storage — page text plus a BM25 index with the page headings as a weighted field — and `search_target_docs`, `read_doc_pages` and `get_peripheral_docs` answer from it with page citations; `fetch_doc` adds Arm documents and PDF URLs to the same store, and the SVD joins register names to the manual's pages. Document extraction and search run locally; `fetch_doc` downloads the requested PDF. Catalog queries contact Arm's catalog, and project creation, pack installation and environment activation can download content through the CMSIS extensions.

In 2.7, the knowledge tools follow the same window routing and are always on.
`knowledge_search`, `knowledge_get` and `knowledge_expand` share a read-only
knowledge engine with the **Knowledge Browser**. It combines the bundled core
index (`resources/knowledge/core.db`), the index a pack ships
(`.knowledge/knowledge.db` next to its PDSC) and the index of a workspace
folder (`.cmsis/knowledge.db`) over procedures, rules, concepts and
troubleshooting knowledge. When a target is active, its board, device, packs
and compiler scope `knowledge_search` to the units that apply; the browser's
search opts into the same context with its "active project" box. Units can
link to reusable assets and related units. Indexes are built outside the
extension.

## Known Limitations and Workarounds

### The AI assistant does not see the tools

**Possible reasons**: The extension is not registered with the assistant, or the assistant has not been restarted since registration.

**Solution**: Run **CMSIS Developer Assistant: Configure Agent** and select the assistant, or register it by hand as described in [Manual agent registration](#manual-agent-registration). Then reload the assistant.

### Port 3001 is already in use

If the port is held by **another VS Code window** with this extension, nothing is wrong: that window is the router and serves all windows, and the extension log says `this window is a worker`.

If the port is held by an unrelated process, set `cmsis-developer-assistant.serverPort` to a free port in the **User** settings (so that all windows agree), reload, and update the MCP configuration of your assistant to match. Windows configured with different ports cannot see each other.

### Two windows are debugging at the same time

Tools without a file path (`read_memory`, `cmsis_action`, `flash`, `reset`, the serial tools) cannot tell which window is meant and return an error naming both. The same holds for several windows of which none is debugging. Click the **CDA robot icon** in the status bar and choose the target window, ask the agent to call `select_debug_window`, or close the other debug session.

### A `gdbtarget` session fails to launch

**Possible reasons**: The named configuration does not exist in `.vscode/launch.json`, the Arm CMSIS Debugger extension is missing, the `program` file (`.axf`/`.elf`) has not been built, or the GDB server (pyOCD or J-Link) is not available.

**Solution**: Start the session once from the CMSIS Solution view by hand. The agent launches exactly the same configuration, so whatever fails interactively fails for the agent too. The error returned by `cmsis_action` and `start_debugging` lists the warnings and errors the debug adapter and the GDB server reported during the call under "Recent problems:"; the GDB server's full log is in `get_recent_problems { sources: ['gdb-server'], minSeverity: 'info' }`, and **Copy Recent Problems** puts the window's recent warnings and errors on the clipboard.

### The agent cannot read the Serial Monitor's session

The Serial Monitor extension (0.13) gives other extensions an API (version 0) that lists ports and starts or stops monitoring a port, but has no event for the data it receives. No tool therefore reads a port the Serial Monitor holds (the tools `serial_subscribe_monitor` and `serial_unsubscribe_monitor`, which could only report this, were removed in 2.9.6). Stop monitoring the port in the Serial Monitor so that the agent can read it with `serial_capture`, or `serial_open` and `serial_read`, which own the port from the MCP server; or read the output in the Serial Monitor panel yourself.

### Kimi Code has no CMSIS tools, or asks before every call

Kimi Code connects to its MCP servers only when it starts, and does not retry a server that did not answer then: start VS Code with the extension first, then `kimi` (restart it if it was already running; `/reload` does not reconnect). The Kimi Code extension for VS Code connects once per window, when it activates; this extension binds its endpoint first thing at activation, and in a folder with a `*.csolution.yml` activates during start-up, so that the two usually meet. If the tools are still missing, reload the window once the status bar shows the CDA robot with **R**. If Kimi Code lists every tool twice, its `mcp.json` has a second entry for this server under another name: _Configure Agent_ and the next activation remove it. A restart of this server later on (a reload of the VS Code window that serves it, for example) no longer costs Kimi the tools: the server offers Kimi Code no event stream that could break, and Kimi reconnects at the next call. `/mcp` in Kimi Code shows the state of each server. Kimi Code asks before every MCP call in its default mode; to allow the CMSIS Developer Assistant tools without asking, add this rule to `~/.kimi-code/config.toml`:

```toml
[[permission.rules]]
decision = "allow"
pattern = "mcp__cmsis-developer-assistant__*"
```

### Claude Desktop cannot connect

Claude Desktop only supports stdio MCP servers and is connected through `mcp-remote`, which needs Node.js with `npx` on the `PATH` of the Claude Desktop process. Install Node.js and restart Claude Desktop.

## Requirements

- **Visual Studio Code** 1.109.0 or newer.
- **Arm CMSIS Debugger** extension for Cortex-M targets, together with a debug probe supported by pyOCD (CMSIS-DAP, ST-Link) or a SEGGER® J-LINK® with the J-Link software installed. The **Arm CMSIS Solution** extension generates the debug configuration.
- **Arm CMSIS Solution**, which VS Code installs with the assistant and starts before it, in every window: the assistant names it as an extension dependency and does not start in a VS Code where CMSIS Solution is uninstalled, disabled or fails to start. A dependency cannot ask for a version, and the assistant needs API version 3 of CMSIS Solution, which a release after 1.72.0 brings, for `cmsis_query` and `cmsis_action`: the extension reads the active solution and target, builds, switches the target and installs packs through that API. With 1.72.0 or older both tools are refused with the hint to update the extension (only `cmsis_action status`, and `open_solution` for a folder that is not open yet, still answer), `get_session_status` says in a line that it is too old, and each window says so at start-up in a warning: **Show CMSIS Solution** opens its page in the Extensions view, **Don't Show Again** silences the warning for that version of CMSIS Solution. `flash`, the debugging tools and the documentation and build-artefact tools work with 1.72.0.
- **An MCP-compatible AI assistant**, for example GitHub Copilot, Claude Code, Claude Desktop, Cline, Cursor, Codex, Gemini CLI, Kilo Code, or Kimi Code.
- **pyOCD** for the `flash` tool comes with the Arm CMSIS Debugger (`tools/pyocd`); `flash` otherwise takes the one the solution's `.cmsis/tools-environment.yml` or the `PATH` names. `cmsis_action load` programs the device through the CMSIS Solution extension instead.
- **Node.js** with `npx` only for Claude Desktop (stdio bridge).

## Related projects

- The [Open-CMSIS-Pack](https://www.open-cmsis-pack.org/) project includes the CMSIS Developer Assistant and the [Arm CMSIS Debugger](https://github.com/Open-CMSIS-Pack/vscode-cmsis-debugger).
- [DebugMCP](https://github.com/microsoft/DebugMCP), the Microsoft project this extension originated from.
- The [Model Context Protocol](https://modelcontextprotocol.io/), the open standard that connects AI agents to tools.
- [pyOCD](https://pyocd.io/), a Python based tool and API for debugging, programming, and exploring Arm Cortex microcontrollers.
- [GDB](https://www.sourceware.org/gdb/), the debugger of the GNU Project.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](../CONTRIBUTING.md) for how to build, test, and submit changes, and [CHANGELOG.md](../CHANGELOG.md) for the release history.

## Security

See [SECURITY.md](../SECURITY.md) for reporting guidance. Do not report security vulnerabilities through public GitHub issues.

## License

Dual-licensed under either of **Apache License, Version 2.0** ([LICENSE](../LICENSE)) or the **MIT License** ([LICENSE-MIT](../LICENSE-MIT)). See [NOTICE](../NOTICE) for provenance and attribution.

Based on **DebugMCP**, originally created by **Oz Zafar**, **Ori Bar-Ilan** and **Karin Brisker** (Microsoft), used under the MIT License. CMSIS/Cortex-M embedded extensions maintained by Arm.

## Trademarks

- Arm, Cortex, and Keil are registered trademarks of Arm Limited (or its subsidiaries or affiliates) in the US and/or elsewhere.
- Windows, Visual Studio Code, VS Code, GitHub Copilot, and the Visual Studio Code icon are trademarks of Microsoft Corporation.
- Mac and macOS are trademarks of Apple Inc., registered in the U.S. and other countries and regions.
- Eclipse, CDT, and CDT.cloud are trademarks of Eclipse Foundation, Inc.
- SEGGER and J-LINK are registered trademarks of SEGGER Microcontroller GmbH.
- Node.js is a registered trademark of the OpenJS Foundation.
- GDB and GCC are part of the GNU Project and are maintained by the Free Software Foundation.
