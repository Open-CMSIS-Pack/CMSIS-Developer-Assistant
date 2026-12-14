# Knowledge tools (`knowledge`)

Three tools over a knowledge index: how-to knowledge next to the *what* of
the documentation tools. Procedures, rules, concepts, and the causes and
fixes of csolution, packchk and svdconv messages are knowledge units in
Markdown; the knowledge-base tooling builds them into one SQLite file,
`knowledge.db`, with the entities they apply to and the relations between
them. [docs/proposals/knowledge-base.md](../proposals/knowledge-base.md) has
the reasons and the open decisions.

The knowledge index is mandatory. The extension ships the core index
(`resources/knowledge/core.db`) and the knowledge tools are always on.
`knowledge.indexPath` replaces the core index, for testing a rebuilt one.
The file is git-ignored and pinned instead: the knowledge-base repository,
which is private, builds it reproducibly from a commit (`scripts/build_core.sh`)
and publishes it as a GitHub release `core-<version>` with its sha256, a
metadata file and `SOURCES.md` in the public repository
[cmsis-knowledge-index](https://github.com/MatthiasHertelArm/cmsis-knowledge-index)
(`scripts/release_core.sh`); `resources/knowledge/core.lock.json` names the
version, the asset URL, the hash, the size, the unit count and the commit.
`npm run knowledge:fetch` downloads the pinned file when the local one is
missing or differs, hash and size checked before it takes the file's place;
`npm run knowledge:check` only verifies; `npm run knowledge:update -- <version>`
rewrites the lock from a release's metadata. Packaging refuses a VSIX whose
index is missing or not the pinned one (`--index-unpinned` lets a rebuilt
index through, loudly, never a missing one), and the CI package job fetches
the index, cached by the pinned hash, before it packages. The logic is
`src/core/knowledge/coreIndexLock.ts`, build tooling that nothing of the
extension imports; `scripts/knowledge-index.ts` is its command line.
The same release carries `SOURCES.md`, the attribution of the index's
content (every source with repository and licence, the copyright lines and
licence texts the MIT and BSD-3-Clause licences require, the NOTICE files of
the Apache-2.0 sources, the text of the LLVM exceptions for a source under
`Apache-2.0 WITH LLVM-exception`, the issue repositories), which the lock names too
(`sources`, `sourcesSha256`): the extension commits and ships the copy
`resources/knowledge/SOURCES.md`, `knowledge:fetch` refreshes it with the
index, `knowledge:check` and packaging hold it to the lock's hash, and
`npm run tpip:report` copies its table of sources into TPIP.md.
Packs, the user and the workspace add their own indexes to it, in this
order: every pack under the pack root and in cpackget's local repository,
and the DFP and BSP folders the CMSIS Solution extension names for the
active target, which reach a pack a csolution names with `path:` outside
the pack root (`KnowledgeHost.packFolders`, filled by `namedPackFolders` in
`src/core/packDocs/targetDocs.ts`); the user's own index,
`~/.cmsis/knowledge.db` (`KnowledgeHost.userFolder`), which every window
reads whatever its workspace; each workspace folder's `.cmsis/knowledge.db`;
the `.cmsis/knowledge.db` beside the active `*.csolution.yml`
(`KnowledgeHost.solutionFiles`, from `getSolutionFile` of CMSIS Solution's
API; `solutionIndexes`), since csolution keeps its `.cmsis/` folder there,
which may lie deeper than the workspace folder. A solution at the root of
its folder keeps the folder's label.
An id is looked up in that order, so the index asked first answers for an id
that two of them have. A file found twice is opened once.

## The workspace index, built by the extension

A project keeps its own units as Markdown in `.cmsis/kb/` of a workspace
folder; the index is `.cmsis/knowledge.db` beside them, the file the
knowledge tools already read for a workspace. The extension builds it, so
that a project needs no Python tool.

- **One format, two builders.** `src/core/knowledge/indexer.ts` writes what
  `cmsis-knowledge build --workspace` (cmsis-developer-assistant-tools 0.2.2,
  format 2, schema 1) writes: the same tables and rows for the units both
  accept. The fixture `src/test/fixtures/knowledge/workspace` carries an index
  the Python tool built, and a test compares the rows of both. The checks
  follow the tool's; the extension's `symptom_regex` check is stricter, and
  its messages about known ids name its own indexes. A change of the format is
  made in the tool and here in one go.
- **Nothing is scoped.** A workspace has no PDSC: no `scoped_to` edge and no
  `info.pack`, so `packScopeOf` gives no scope and the units are offered to
  every project their `applies_to` fits. The names of `applies_to` are
  written in the form a project yields (`contextEntities`), unconfirmed,
  unless the core index or a pack's index has the entity
  (`KnowledgeHandler.knownIndexFiles`); those indexes also make their ids
  valid relation targets. `runs` links a procedure to `tool:` nodes.
- **The reader's checks, not a copy of them.** A `symptom_regex` is checked
  with `compileSymptomPattern`, the grammar the reader matches with.
- **Never half an index.** The new file is written next to the old one and
  renamed over it; the window's open index set is closed first, since
  Windows refuses to replace an open file. Another window's reader cannot be
  closed from here: when the rename stays refused, the rows go into the old
  file in one transaction (`rewriteIndex`), which a reader sees whole or not
  at all, and the other window opens the file again at its next call, since
  its size or time changed. An index with errors is not written, and the old
  one stays.
- **Asked, not done.** `src/workspaceKnowledge.ts` checks each folder at
  activation, when a folder is added and a moment after a unit changes
  (`indexState`: missing, or older than the newest file or folder under
  `.cmsis/kb`, so a deleted unit counts). A missing or stale index gets one
  notification that offers the build; *Not Now* and a failed build are not
  asked again in this window until a unit changes. The findings go to the Problems view by
  unit file and line. The command **Build Local Knowledge Indexes** builds
  every folder with units on demand: the user's, each workspace folder's and
  the folder of the active `*.csolution.yml`, where csolution keeps its
  `.cmsis/` (`solutionFolders`, from `KnowledgeHandler.activeSolutionFiles`);
  a change under any `.cmsis/kb` of the workspace is asked about for the
  folder that holds it (`unitsRootOf`), named by its solution. A build ends when the index is written: the notification of its
  result is shown and not waited for, because VS Code settles a notification
  only when somebody closes it (issue #163). When a workspace folder's
  `.cmsis` is a link whose real place lies outside the folder, the index is
  written where it leads, and that notification names the real place, taken
  at the write (`linkedTo`) and shown as plain text (POSIX only; not for the
  user's own `~/.cmsis`, which a dotfiles set-up may link). After a build that wrote the
  index, units dated ahead of the clock leave it older than they are; that
  state counts as asked about, so the build is not offered again for it.
- **One name, no migration.** The previews named the folder `.cmsis/units`
  (issue #164). A workspace folder that has it and no `.cmsis/kb` is told to
  rename it (`unitsFolderBefore`), once per window and by the command. The
  old folder is never read and never moved; an index built from it is still
  opened, since the index file kept its name.
- **The user's own units.** `.cmsis/kb` of the home folder is built by the
  same builder into `~/.cmsis/knowledge.db`, beside the user's documents
  (`~/.cmsis/docs.yml`): the same format (`info.scope` stays `workspace`),
  nothing scoped. The same command builds it, and a question of its own
  offers it. Every window sees those
  units, so the question is one for all of them: the window that has the
  focus asks, one without it looks again when it gets the focus, and the
  state asked about is kept in `globalState` (`USER_ASKED_KEY`), where the
  other windows and the next start find it. A watcher of its own tells of
  changes, since the units lie outside the workspace.
  Every window reads that file, so a build in one window meets the open
  readers of the others, which is what the rewrite in place is for. A
  workspace's index is built against the user's (its ids are relation
  targets, and a workspace unit with one of them gets a warning), the user's
  own against the core index and the packs only, since it is read in every
  workspace (`knownIndexFiles(withUser)`). All builds share one collection
  in the Problems view; a build clears the entries under its own units
  folder and no others, because the home folder holds the workspace folders.
  The home folder opened as a workspace folder is the user's folder, once.

- **Knowledge first.** A skill is loaded because its description matches
  the task; a knowledge unit is not. So after the tool rules, the instructions
  open with one sentence that says it: before a CMSIS task, look the
  procedure up with `knowledge_search` and follow it (`KNOWLEDGE_FIRST`), and
  the first `get_session_status` repeats it in a line (`KNOWLEDGE_REMINDER`).
- **One installed skill.** `cmsis-help` is the only skill the extension
  installs. It is the health check and the router: the session state, the
  debug windows and the recent problems, then the debug topic or the knowledge
  procedure for the task. Every other procedure is a unit of the index. The
  CDA procedure sources, assets and routing definitions are authored in
  `cmsis-knowledge-base/sources/cda-procedures`. Its converter reads their
  source catalog, while this extension's catalog contains only `cmsis-help`.
  The knowledge base also fetches and converts upstream cmsis-skills, including
  the bring-up, pack, Ethos-U and stream procedures.
  The installer's sweep removes every other skill this extension installed.

- **A task name leads to its procedure.** BM25 over title, summary, body
  and triggers ranks a short reference unit that carries a word in its title
  above a procedure that names the word once in a long description, so
  `HardFault` did not reach `proc-cmsis-debug-live` and `create a new
  project` neither `route-project` nor `proc-cmsis-bootstrap`. A question
  of at most three content words is taken as a task name: the procedures and
  routing units whose title, summary or triggers name all of its words (all
  but one of three; two adjacent words also as one identifier, `hard fault`
  as `HardFault`) get a bonus above the spread of the rank scores
  (`HOW_TO_BONUS` in `search.ts`, `KnowledgeIndex.howToCoverage`). Longer
  questions carry specifics the reference text answers better and get none;
  the golden set of the knowledge base (`tests/eval_search.js`) is the
  measure for any change here.
- **An id leads to its unit.** BM25 splits `proc-cmsis-debug-live` into four
  words that dozens of units carry, so a search for an id an agent already
  has did not find that unit first (a tester's agent tried nine times
  before it found `knowledge_get`). A word of the query that is a unit's id
  now puts that unit first, above an exact symptom (`ID_BONUS`); a query of
  one word that is no id but starts the ids of at most ten units
  (`proc-cmsis-debug`) puts those first (`ID_PREFIX_BONUS`,
  `unitsNamed()` in `search.ts`, `unitIdsWithPrefix` of the reader). The
  filters still apply: `types`, `domain` and the project context can leave
  the named unit out, and `knowledge_get` reads it regardless.
- **Files of a unit.** A skill's templates and scripts are `asset` entities
  with the file as body, referenced by their procedure. `knowledge_get` on a
  procedure lists them by the path its text uses, and returns one by its id
  (`KnowledgeIndex.assetsOf`). They are not in the search index.
- **A read link is a pointer, not a statement.** A core index can hold
  edges that no unit states: a model read them out of the text of a unit,
  and the knowledge base stores them under relation names of their own
  (`READ_RELATIONS` in `store.ts`: `details`, `builds_on`, `uses`, `about`,
  `see_also`, `example`), each with its quote in the edge's `qual`. They
  give a section of a manual, which states no relation, a way on to other
  units and to the entities it is about; nobody reviewed them. So a read
  link never acts like a stated relation. The search reads none of them: a
  unit replaces the unit it `refines`, and the knowledge base measured that
  `details` links under that name take hit@5 of its golden set from 0.94 to
  0.70. And `neighbours()` sorts them after the stated relations, so that
  where `knowledge_expand` and the browser cut a list, no stated relation
  makes room for a read link. Among themselves they stand in the order of
  their use to a reader, which is the order of `READ_RELATIONS`: the
  general text that a unit details first, the entity that it only takes as
  its example last. An index without read links (an older core index, a
  pack's, the workspace's) gives the lines it gave before.
- **The reply says what it leaves out.** A node can have hundreds of
  relations, and `knowledge_expand` prints 40. The header of a cut list
  without `relation` names every relation of the node with its count (`relationCountsOf`), so
  that the agent knows which `relation` narrows it, and says the order when
  read links are among the lines. The quotes of a read link, which say why
  it is there, are shown for one relation only: under every line of a
  mixed list they would double the reply, and `neighbours()` reads them
  only when asked; a quote over 300 characters is cut, never inside a
  character, in the text and in the structured reply alike. `knowledge_get` names the read links of a unit by their
  counts, because the stated relations of the frontmatter are all that it
  shows, and a section of a manual has none: nothing else would point from
  it to `knowledge_expand`. The browser draws a read link dashed, in the
  colour of the stated relation nearest to it.
- **A pack's units stay with the pack.** A unit a pack ships is scoped to
  the pack by its `scoped_to` edge, and when its index was built without
  those edges, by the index it comes from: `packScopeOf` reads the pack from
  the index's info table (`pack`, written by `cmsis-knowledge`) or else from
  its label, so that no pack unit is ever universal (an index of a C++ book
  showed up in a Cortex-M55 search). Search runs over the view
  `forContext(context)` of the open set: the base, the workspace and the
  packs the project uses. A pack outside the project takes no candidate
  slot and its symptom patterns never run; `knowledge_get` and
  `knowledge_expand` still read it, and the `Indexes:` line of a search
  says that its pack is not in the project. Each index contributes up to
  `CANDIDATES` BM25 hits of its own (`MemberView.bm25`), so pack hits do
  not crowd the core's out before the filters run. The context itself is
  built on the whole set (`contextEntities`): a pack's board entity is what
  brings the pack into the context. A component of the cbuild file names
  its vendor (`Infineon::Device:Startup`), and only that vendor's entity
  joins the context, without bundle and variant; the lookup by the name
  alone, which would bring `Device:Startup` of some 40 vendors and so their
  units, is left to a component given without a vendor (`CMSIS:CORE`).
- **Symptom matching cannot backtrack.** Any index may supply a
  `symptom_regex`; heuristic checks on a native regexp miss ambiguous
  alternatives and adjacent repetitions. `symptomPattern.ts` instead
  compiles a restricted grammar into a bounded automaton. A state is visited
  at most once per input position, including when the match may start
  anywhere, so alternatives and repetitions never multiply the work
  exponentially. Native regexp matching sees only individual character
  atoms, never a complete index-supplied pattern. Character classes,
  anchors, alternation, unquantified groups and quantifiers on character
  atoms cover the core catalogue. Quantified groups, references,
  lookarounds and unsupported escapes are refused and counted as unusable,
  with malformed or oversized patterns. Source length, nesting, expanded
  state count and input length are bounded before work or allocation;
  matching still uses at most the first 2 000 characters of each line.
  An aggregate step budget is shared across patterns, lines, messages and
  active indexes: many individually bounded matches must not monopolise the
  extension host either. Exhaustion fails explicitly as an incomplete
  search, never a nonmatch or a partial list presented as complete. Index
  opening streams symptom rows and caps the aggregate number of attempted
  patterns and retained states across the open set; exceeding either cap
  closes the files and refuses the set instead of silently omitting units.
  The core catalogue remains compatible, checked against the pinned index.
- **The failed build's lookup follows the active target.** The
  `Known message:` lines of a failed build (`knownMessageLookup.ts`,
  `KnowledgeHandler.knownMessageLines`) read the facts of the window's
  active target at each build, not the context of the last search, so a
  build in another project names that project's pack units.
- **A summary line is no cause.** csolution follows the errors of a context
  with `processing context '…' failed`. A unit the index marks
  `role: summary` is named after the others and worded as a summary, and
  left out when a real unit was found for an earlier error line
  (`knownMessages()`), so a failed build does not send the agent to a unit
  that only says "fix the errors before this line".

## The knowledge browser

The command **Open Knowledge Browser** shows the index to the people who
write and review it: a list of all units with filters and the tools' search,
one node in full, its relations as a graph that can be walked, and the
figures of the index. It reads the same open index as the tools and changes
nothing. The browser and the tools both use the mandatory knowledge index.

- **Data and page are apart.** `core/knowledge/browse.ts` turns the index
  into plain data (`unitRows`, `overviewOf`, `detailOf`, `graphAround`) and
  is tested without an editor. `knowledgePanel.ts` passes messages;
  `knowledgePanelPage.ts` is the page's stylesheet and script.
- **Collections.** Filters by type, domain and collection: the source a
  unit came from (`zephyr`, `issues-pyocd`, …), so a reviewer can take one
  source at a time. Units the knowledge base builds without a collection
  are grouped by kind (`skills`, `error-catalog`, `routing`, `extracted`).
- **Text from anyone.** A unit's Markdown is rendered by `renderMarkdown`,
  which escapes the source and then adds its own tags, so the page never
  gets a tag or attribute of the source. The page's script runs under a
  nonce and builds everything else with `textContent`.
- **What the page may ask for.** Open an `http`/`https` link, open the
  Markdown file the index names for a unit, copy an id, open the knowledge
  settings. Each is checked in `knowledgePanel.ts`.
- **The graph is laid out in the page**: the node in the centre, its
  relations on a ring, theirs on a second one, at most 70 nodes.

## Where to look

| Path | What |
| ---- | ---- |
| `src/core/knowledge/store.ts` | `KnowledgeReader`, `KnowledgeIndex` (one file: the SQL over `nodes`, `edges`, `nodes_fts`), `KnowledgeSet` (several, merged) |
| `src/core/knowledge/symptomPattern.ts` | The restricted symptom grammar and bounded, non-backtracking matcher |
| `src/core/knowledge/packIndexes.ts` | Where the indexes of packs, the user and the workspace are found (`PACK_INDEX`, `WORKSPACE_INDEX`, `userIndexes`), the folders of the active target's packs included (`packFolderIndexes`) |
| `src/core/knowledge/indexer.ts` | The index builder of a workspace folder and of the home folder: `buildWorkspaceIndex`, `indexState`, the unit checks, `rewriteIndex` |
| `src/workspaceKnowledge.ts` | When to ask for a build, the command Build Local Knowledge Indexes, the Problems view |
| `src/core/knowledge/search.ts` | `searchKnowledge`, `contextEntities`, `inScope`, `appliesIn`, `isIncomplete`, `knownMessages` |
| `src/core/knowledge/projectFacts.ts` | The facts of the active target |
| `src/knowledgeHandler.ts` | `handleKnowledgeSearch`, `handleKnowledgeGet`, `handleKnowledgeExpand`, the reply texts |
| `src/knowledgeTools.ts` | Tool names and schemas |
| `src/core/knowledge/browse.ts` | The browser's data: list, overview, one node, the neighbourhood, Markdown as HTML |
| `src/knowledgePanel.ts`, `src/knowledgePanelPage.ts` | The knowledge browser: messages and guards; the page's style and script |
| `src/packDocsHost.ts` | The settings read per call (`knowledge.indexPath`, `knowledge.includeIncomplete`) and the host |
| `src/test/knowledge.test.ts` | An index written in the test, the retrieval cases of the prototype, the handler and the dispatch; a pack built by `cmsis-knowledge` in `src/test/fixtures/knowledge/packs` |
| `src/test/knowledgeIndexer.test.ts` | The workspace builder against the index `cmsis-knowledge` built in `src/test/fixtures/knowledge/workspace`, the state, the failures |
