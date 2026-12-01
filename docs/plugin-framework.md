# TSPP feature plugin framework

Each TSPP feature is a self-contained plugin. Feature-specific compiler, language
service, LSP, and editor code belongs to the feature package; core packages own
only loading, composition, transport, and stable SDK contracts.

```mermaid
flowchart LR
    Config[tsppconfig.json plugins] --> Resolver[package resolution]
    Resolver --> CompilerHost[compiler facet host]
    Resolver --> LSHost[language-service facet host]
    Resolver -.-> LSPHost[optional future LSP facet host]
    Resolver --> EditorBuild[optional editor contribution builder]

    Feature[feature package] --> SDK[@tspp/plugin-sdk]
    Feature --> CompilerHost
    Feature --> LSHost
    Feature -. optional .-> LSPHost
    Feature --> EditorBuild

    CompilerHost --> Compiler[TSPP compiler]
    LSHost --> Server[TSPP tsserver]
    LSPHost --> LSP[typescript-language-server]
    EditorBuild --> Editor[VS Code extension]
```

## Ownership rule

> Feature code belongs to the feature package, shared mechanisms belong to the
> core, integration shapes belong to the SDK, and loading and composition belong
> to the host.

A feature package may expose four facets:

- `compiler`: parsing, checking, diagnostics, and lowering;
- `languageService`: feature-specific synchronous semantic contributions not
  already derived by the standard TypeScript language service: Quick Info and
  semantic tokens;
- `lsp`: reserved for capabilities that cannot be represented by tsserver; no
  current feature needs this escape hatch;
- `editor`: optional editor metadata: grammars, keywords, and views. An artifact
  view names a kind of analysis artifact; an overlay view reads a program for text
  that stands in for ranges of a file. Hosts turn views into commands, output tabs,
  and hovers, so no host knows which plugin a view belongs to.

Plugins depend on `@tspp/plugin-sdk` and on the public TypeScript API the host
hands them as `context.ts`, never on compiler internals, a TypeScript package of
their own at run time, or another feature implementation. Hosts load only the
facet they own.

Plugin syntax exists only in `.tspp` and `.d.tspp` files. The host enforces this
at every slot: `.ts`, `.d.ts`, and JavaScript files are plain TypeScript, whatever
plugins the project has active.

## Syntax ownership

Plugins stay additive because the host knows which plugin each piece of source
belongs to, and nothing depends on the order plugins were loaded in:

- **Claims.** A syntax extension lists its `keywords`, a preprocessor its `claims`,
  and an interface member binding its `keywords`. The host refuses a second
  plugin's claim on the same word in the same position at activation, and refuses
  to parse when two plugins' `isStart` both accept the same token. A word may be
  shared when every plugin claiming it marks it `shared`, both on the syntax
  extension and in the manifest: the plugins then tell their syntax apart in
  `isStart` alone, without types, since lowering happens while parsing. The
  value-level `match` of `nominal-types` and the type-pattern `match` of
  `type-computation` share the word this way, and agree through the SDK's
  `startsTypePatternArms`. Manifests repeat the claims for editor builds that do
  not activate plugins, and `integration/test/relations.test.cjs` checks that the
  two agree.
- **Ownership.** The host records which plugin parsed each syntax node and which
  plugin rewrote each span of projected text.
  `getTSPPSyntaxOwners` answers from those two records, innermost plugin first.
- **Dispatch.** `filterDiagnostic` only sees diagnostics inside its plugin's syntax.
  `restoreDeclaration` and `restoreCompatibilityDeclaration` answer only for their
  plugin's nodes, and at most one plugin may answer for any other node. Quick Info
  asks the owners first, then the other plugins by id, and tells each provider
  whether it owns the position (`request.owned`).
- **Order.** Preprocessors, their declaration restorers, diagnostic providers,
  rebuilders, analyzers, and type extensions run in plugin id order, not load order.

## Project declaration

A project declares its plugins in the `compilerOptions.plugins` array:

```json
{
  "compilerOptions": {
    "plugins": [
      {
        "name": "ts-plus-plus/plugins/modern-syntax",
        "tspp": true
      }
    ]
  }
}
```

The `tspp` marker distinguishes a feature plugin from an ordinary TypeScript
language-service plugin. The compiler CLI and tsserver resolve the name from the
project's `node_modules`, so any package can be a plugin. This repository's plugins
are never published on their own: `ts-plus-plus` ships them as
`ts-plus-plus/plugins/<name>`, along with their other entry points such as
`ts-plus-plus/plugins/formal-verification/smt`. `scripts/plugin-entries.mjs` writes
those forwarding entries from each plugin's `exports`.

The compiler activates compiler facets before parsing project source files; tsserver
activates compiler and language-service facets before constructing the configured
project. `typescript-language-server` stays a generic LSP-to-tsserver bridge and the
VS Code extension a generic client; neither has a branch for any plugin.

## Lowering

Syntax plugins desugar while parsing: the parser hands them a cursor with its own
factory, and they return ordinary TypeScript nodes that the upstream binder, checker,
and emitter process unchanged. The one thing the printer does differently in a `.tspp`
file is where those nodes sit: they have no width and lie at the end of the syntax they
replace, right before the next statement's comments. It lays them out as code it
generated rather than by source lines, and leaves those comments to the next statement
(`compiler/tspp/emit.ts`).

```text
use value <- acquire(arg); rest(value)
        ↓
return acquire(arg, value => { return rest(value); })

def point = { x: 1 };
        ↓
const point = { x: 1 } as const;
```

The SDK holds the compiler details each plugin would otherwise repeat:

- `markGenerated` gives generated nodes the source positions editor services and
  declaration output expect;
- `createLoweredArrowToken` gives a function a plugin lowers to an empty `=>`, and
  `isLoweredFunction` tells it from a scope the author wrote, so a hole of an operator
  section reaches through it, a `use` continuation included;
- `replaceChild` rewrites syntax a plugin has just parsed;
- `createGeneratedName` gives a name that stays unique in JavaScript.

## Project configuration

TS++ projects use `tsppconfig.json`. The TS++ command line, language server, and editor
extension discover that configuration without falling back to `tsconfig.json` or
`jsconfig.json`. Explicit variant names such as `tsppconfig.test.json` support multiple
configurations. Directory project references and directory-based builds select
`tsppconfig.json`; explicit `extends` files may still share ordinary JSON options.

Ordinary TypeScript projects keep `tsconfig.json` and `jsconfig.json`, including the
compiler's TypeScript API defaults and the build configurations of packages implemented
in TypeScript. Product configuration selection belongs to the host, not to a feature
plugin. The editor associates TS++ configurations with JSONC, supplies local option
schemas, and reports configuration diagnostics through the TS++ compiler.

The `project-configuration` host slot carries that identity through configuration
parsing, solution builds, and reconstructed compiler/watch hosts. It selects the
configuration before plugin loading can run. Shared `extends` caches keep separate
entries for the two directory-default rules; file changes invalidate both. Ordinary
configured projects also retain the upstream source extensions, so broad includes or
triple-slash references cannot accidentally import TS++ globals. Explicit host extension
support and configuration-free `createProgram` calls retain their existing contracts.

Explicit JSON project references retain their originating product through weak metadata
on the parsed compiler options and the cached project host. This lets an explicitly named
configuration load its feature plugins without registering a global identity for its path
or changing the caller's original TypeScript host. API consumers that explicitly select
TS++ mode can use `createTSPPConfigHost` to obtain an isolated host wrapper.

## Reading declarations across plugin sets

This is designed behaviour, not a fallback for something that went wrong:

> A `.d.tspp` file is read only by a project that has every plugin whose syntax the file
> holds. Any other project reads the compatible `.d.ts` beside it.

A `.d.tspp` file's first line names those plugins (`// @tspp-plugins a,b`), or none
(`// @tspp-plugins`); the host compares it with the active ones during module resolution,
before recording the resolved path, extension, or package identity. A program's file-loading
path also checks explicit roots and custom host results. Package `tsppTypes`, the
`tspp-types` condition, and project references all follow the rule.

The rule counts each file's syntax, not every plugin of the project that wrote it, so a
project needs only the plugins of the files it reads: a library's macro can be invoked by
a project with just the macros plugin. A plugin's syntax is in a file wherever the two
outputs differ: where it restores a declaration for `.d.tspp` output, even as nothing,
where it restores a function clause or prefix, and where it writes a declaration otherwise
in the compatible `.d.ts`, as a plugin whose syntax the upstream printer keeps does. The
writer records them while the file prints and narrows the header, written first with every
active plugin, afterwards; the header stays one line, so declaration maps keep their lines.
Each file is read one way or the other on its own, so a project may read some files of a
package with their syntax and the rest as they lower.

The module resolver's two declaration-selection call sites use the existing
`declaration-output` host helper. Waiting until a file is loaded leaves a `.d.tspp`
resolution pointing at `.d.ts` content, which breaks declaration barrels and repeated
imports. This is a declaration compatibility rule shared by all plugins; rewriting
source syntax cannot repair module-cache identities. Interoperability tests cover
the resulting path, extension, package identity, and mixed TS/TS++ imports.

What a project without the plugin gets is what the syntax lowers to. Its types still
hold, and it cannot use the plugin's syntax on them. A type TypeScript cannot express is
`unknown` in that output, so `Holds<F: Type => Type>` accepts what its kinds would refuse.
That is the price of leaving a plugin out, and enabling the plugin is how to pay it back.
A `.ts` file always reads the `.d.ts`. A `.d.tspp` file without a header, or without a
`.d.ts` beside it, is read as it is.

## Rules

- no feature ID conditionals in compiler, tsserver, LSP, or editor code;
- no plugin-to-plugin implementation imports, and no plugin spelling another's id
  or keywords, even in a string or a regular expression (`getSyntaxKeywords` answers
  what a plugin needs to know about active syntax);
- registrations return disposers and are owned by a host lifecycle;
- duplicate IDs and incompatible API versions fail at activation;
- plugin packages are resolved from the declaring project;
- standard language-service behavior is reused instead of reimplemented;
- new SDK ports require a concrete feature consumer.

## Asynchronous program analysis

Complex features register a `TSPPProgramAnalyzer`. The compiler hands it the
authored text of the root source files and awaits analyzers before choosing the
CLI exit status. An analyzer never receives a `Program`, checker, compiler node,
host, or filesystem capability. It can ask for more, delivered as ranges of the
authored text that the host computes only on request:

- `needsCallTargets`: for every call and `new` expression, the declarations of the
  symbol its callee names (a `super(...)` call names the base class);
- `needsClassAncestry`: each class's `extends` chain, nearest first, and whether the
  chain could be followed to its end.

Analyzers run in one-shot, incremental, and watch compilations and in solution
builds, which load each project's plugins as they reach it. A build info file records
no analyzer errors, so a project with some is built again next time. Tsserver caches
analyzer results per `Program`; a finished analysis requests the existing project
diagnostic refresh, and the LSP bridge publishes the merged diagnostics.

Analyzers may attach `TSPPAnalysisArtifact` values to their diagnostic array:
immutable, compiler-neutral text outputs identified by source location, language,
name, and status. The compiler caches them per `Program` without interpreting them,
and the VS Code command **TS++: Show Analysis Artifacts** opens the current file's
artifacts beside the source. Formal verification publishes replayable SMT-LIB this
way, and type computation its normalized MLTT forms.

`ts-plus-plus/plugins/formal-verification` owns proof-point discovery, SMT lowering,
Z3 worker isolation, timeouts, and diagnostics; the compiler owns only scheduling and
diagnostic transport. It parses each file with the host's parser
(`context.ts.createSourceFile`), so every active plugin's syntax is already lowered to
ordinary TypeScript, and knows no other plugin except through the optional
nominal-types ADT API.

## Length-preserving source projections

Syntax with no parser position to start from can be erased before ordinary TypeScript
parsing by a registered source preprocessor. A preprocessor sees text and has to guess
the grammar around it, so syntax that starts at a position the parser asks about uses a
syntax extension instead: a proof directive is a `statement` and a refinement clause a
`postfix-type`, so neither can be mistaken for a member name or depend on what another
plugin writes beside it. A preprocessor may replace characters but must preserve
the exact UTF-16 length and every line break. The host retains the original text
for plugin analysis while the upstream parser, checker, language service, and
emitter see the projection. This lets formal contracts remain entirely inside
their feature plugin without adding contract-specific AST fields to TypeScript.

Every preprocessor receives the authored text and the host merges the results, so
none sees another's work. Where two rewrite the same text differently, the first
by plugin id keeps it and the file gets a diagnostic. Preprocessors search through
`maskNonCode` from the SDK, so strings and comments are never taken for syntax.

## Tooling and observability

The VS Code client exposes generic views for active plugin manifests, projected
TypeScript, and analyzer artifacts, and imports no feature implementation. Plugins
declare grammars and views in their `editor` facet;
`packages/vscode-extension/scripts/build-plugin-grammar.mjs` merges them into the files
the extension ships and checks that `package.json`, which VS Code reads first, repeats
each command. The playground reads the same views for its output tabs and hovers, and
finds the plugins through its package dependencies.

The playground starts a fresh Web Worker whenever its plugin set changes, so
registrations from one configuration cannot leak into another. A host may still need
an adapter for what only it can supply: the playground runs Z3 in a browser worker and
evaluates macro modules itself, which are the only places a host names a plugin.

A rebuilder that parses in another thread loads the plugins named by
`request.pluginModulePaths` first, because a project's text holds every active
plugin's syntax. The compile-time macro worker is the first consumer.

## What keeps plugins additive

- `integration/test/cli-matrix.test.cjs` runs every plugin alone, every pair, every
  set without one plugin, and all of them through the real command line, and each must
  keep reporting its own errors. A new plugin must be described there; the test fails
  otherwise.
- `integration/test/inert-plugins.test.cjs` compiles every example with each plugin it
  does not use: the errors and the JavaScript must not change. This is what additive
  means. It also writes every keyword a manifest lists as a member name, where
  TypeScript takes any word: the program must not change.
- `integration/test/nesting-matrix.test.cjs` writes each plugin's syntax inside each
  other plugin's. A plugin lists where it holds code and what it can be held in, so a
  new plugin adds one entry rather than one test per pair. Each pairing must run to its
  value and keep its errors, and a declaration must keep the syntax it holds. A plugin
  that holds expressions also says where a section's hole reaches through it, so one
  that lowers to a function cannot leave out `createLoweredArrowToken` unnoticed.
- `integration/test/boundaries.test.cjs` scans the strings and regular expressions of
  plugins and hosts for other plugins' ids and keywords, which ESLint cannot see.
- `integration/test/composition.test.cjs` holds the interactions worth stating by
  hand, such as a `match` inside a section or a contract over a lowered `do`.

## Names plugin syntax takes

Syntax lowers while parsing, before names are bound, so a plugin cannot ask what a
word means. A plugin that takes an ordinary word treats the file's own imports and
top-level declarations of it as the author's. Anything it cannot see from there, such
as a global from another file or a parameter, it reports once the checker can resolve
the name, and never silently reads as its syntax. `_` and the built-in terms of type
computation (`Nat`, `Pair`, ...) work this way.

## Semantic kernels are not one universal IR

A plugin may extract a pure semantic kernel when more than one host surface needs the
same algebra; that does not put unrelated algebras in one shared package. Type
computation's private MLTT core has no compiler, SDK, editor, or solver dependency,
while the verification IR behind Z3 represents first-order solver formulas. They stay
separate: sharing utilities is fine when real duplication appears, merging two models
because both are called “IR” is not. A kernel stays an internal module until a second
concrete consumer justifies a package. Type computation's
[README](../packages/plugins/type-computation/README.md) explains how its terms lower.

## Declaration extensions

Declaration plugins register a syntax extension at the `declaration` position
and return ordinary upstream declaration nodes built with the parser's factory.
The host records plugin ownership out of band; the binder, checker, and
transformers process the lowered declarations unchanged, and the extension's
`restoreDeclaration`/`restoreCompatibilityDeclaration` give the text of
`.d.tspp` and compatible `.d.ts` output. `restoreDeclaration` prints what it holds
with the `printNested` it receives, so another plugin's syntax inside a declaration
is restored by that plugin instead of printing as what it lowered to.

## Plugin-owned diagnostics and checks

Plugins report diagnostics with their own codes and messages; the core has no
plugin message in `diagnosticMessages.json`. The parser cursor's `parseErrorAt`
and the type host's `error` take the plugin's code (18086 when it passes none),
and diagnostic providers build `Diagnostic` objects themselves. A check that
needs the checker's relations, such as the static side of `implements` for
static interface members, runs in a diagnostic provider through
`TSPPTypeOperations`: binding `this`, anonymous object and intersection types,
and the error the checker would report for an assignment, with its
elaboration. The type extension host offers the same operations.

## Core modification rules

The compiler package stays as close to upstream TypeScript as possible. Against
the upstream baseline (the `tspp-core-baseline` tag):

1. **Only slot call sites.** Every change to an upstream file is a call site of a
   registered slot and carries the marker `// TSPP-SLOT(<slot>)` on an added
   line. Call sites forward to the slot implementation in one or a few lines.
   JSON has no comments, so a diagnostic message added for a slot carries the
   marker in a `"tsppSlot"` field.
2. **Implementations live in new files.** Slot implementations, the plugin
   registry, and product-layer logic live in `packages/compiler/src/compiler/tspp/`,
   `services/tspp/`, and `server/tspp/`.
3. **No upstream restructuring.** Upstream signatures, names, order, formatting,
   and comments stay as they are; extra data goes in `WeakMap` side tables, not
   in new fields on upstream nodes.
4. **No new `SyntaxKind`s.** Plugins lower their syntax to ordinary nodes.
5. **`.ts` means upstream.** With or without plugins, `.ts` files compile exactly
   as upstream: no new keywords, no new syntax.
6. **Slot admission.** A new slot must be describable without naming a feature,
   have an existing plugin that uses it immediately, and explain why existing
   slots or desugaring to plain TypeScript cannot do the job. It is registered in
   the table below when it lands.
7. **Plugin relationships only through manifests.** The only lasting relationship
   between plugins is a one-way dependency declared in the manifest and used
   through the provider's API.

`node scripts/core-diff.mjs` (`pnpm core-diff`) reports the changed lines per
upstream file and lists hunks without a marker. CI runs it with `--check`
(`pnpm core-diff:check`), which fails on an unmarked hunk, on a hunk too long to
be a call site, on a new file outside the `tspp/` directories, or when the changed
lines exceed the budget in the script. Lower the budget when the core shrinks; raising it needs the same review
as a new slot.

## Slot registry

Feature slots are what plugins register with, through `context.compiler` (or
`context.languageService` for Quick Info, semantic tokens, and formatting). The host implementation
lives in `compiler/tspp/registry.ts` unless noted. Every call site carries its slot's
marker, so searching for `TSPP-SLOT(<slot>)` lists them. `program-analysis` has none of
its own: it runs from the `command-line` and `plugin-host` call sites.

| Slot | Registration | Host |
|---|---|---|
| `source-projection` | `registerSourcePreprocessor` (`preprocess`, `restoreFunctionPrefix`, `restoreFunctionClause`, `getBoundChild`) | `registry.ts`, `compiler/tspp/emit.ts` |
| `syntax-extension` | `registerSyntaxExtension` (positions `expression`, `primary-expression`, `argument`, `statement`, `function-body`, `declaration`, `type`, `postfix-type`, `type-parameter-annotation`, `type-alias-annotation`, `function-clause`, `header-clause`; `restoreDeclaration`, `restoreCompatibilityDeclaration`, `restoreFunctionClause`, `getBoundChild`, `isSourceCopy`, `lowerSignature`, which lowers the parameters of a finished function, method, or arrow function; the claimed words also join keyword completions) | `registry.ts`, `emit.ts`, `services/tspp/syntax.ts` |
| `diagnostics` | `registerDiagnosticProvider` (`getSemanticDiagnostics`, which also receives the checker's `TSPPTypeOperations`, and `filterDiagnostic`) | `registry.ts`, `compiler/tspp/types.ts` |
| `interface-member-binding` | `registerInterfaceMemberBinding` (`isStaticMember`) | `registry.ts` |
| `program-rebuild` | `registerProgramRebuilder` | `compiler/tspp/rebuild.ts` |
| `program-analysis` | `registerProgramAnalyzer` | `compiler/tspp/analysis.ts` |
| `type-extension` | `registerTypeExtension` | `compiler/tspp/types.ts` |
| `signature-constraint` | `registerSignatureConstraint` (`isOverloadApplicable`, `whyNotRelated`, `getMember`, `getMembers`) | `compiler/tspp/types.ts` |
| `quick-info` | `languageService.registerQuickInfoProvider` | `services/tspp/quickInfo.ts` |
| `semantic-tokens` | `languageService.registerSemanticTokensProvider` | `services/tspp/syntax.ts` |
| `formatting` | `languageService.registerFormattingProvider` | `compiler/tspp/registry.ts`, `services/tspp/formatting.ts` |

The `type-extension` slot also checks extension-owned expressions and applies
location-scoped type refinements. An expression extension must check its children
through the host before returning a type. The host provides contextual types,
fresh rigid parameters, substitution, and ordinary assignment checks; evidence
and its scope belong to the plugin. Ordinary TypeScript desugaring cannot express
branch-local equations or open an existential parameter. Indexed data matching
uses these operations without changing global type declarations or filtering out
failed expression checks. Zero-plugin parity remains covered by its own tests.

`formatting` wraps the language service's three formatting entry points. TypeScript's
formatter reads the projected text and the lowered tree, where plugin syntax can look like
whitespace, so the host keeps only its edits that change nothing but whitespace (and
semicolons, when asked to add or remove them) in the authored text. It also drops the ones
that touch projected characters, split a token of plugin syntax such as `=>>`, or leave
spaces at the end of a line.

Each plugin then lays out its own syntax. The request tells a provider which ranges are its
syntax (`ownedRanges`), which of them the formatter does not lay out at all
(`unformattedRanges`: projected text, nodes it leaves as written, and the statement around
an expression of plugin syntax), and what indentation a line has once laid out
(`indentationAt`). A plugin edit is kept only inside the requested range and the plugin's
syntax, outside comments and literals, and changing only whitespace. Inside
`unformattedRanges`, or when it is `decisive`, it takes the place of any formatter edit it
overlaps; elsewhere it gives way to one, so that the two never take turns.

Most plugins register the SDK's `formatTSPPSyntax`, which lays out `unformattedRanges` with
`layoutTSPPCode` (indentation by brackets and continuation lines, spaces between code) and
tidies the spaces of the rest. A plugin adds to it where it knows more: advanced classes
lay out whole classes with fields, since the formatter indents their accessors wrongly, and
modern syntax lays out `use` continuations and continues lines at `in`.

`pnpm test:examples` formats every example through tsserver and fails when formatting it
again changes it, when the example without indentation formats to other text, or when the
JavaScript emitted from the formatted sources changes in any byte.

`interface-member-binding` is a controlled exception to rule 6: its one consumer's feature
is what the slot does, so it cannot really be described without naming that feature. It
stays because binding and name resolution cannot be reached any other way. It is no
precedent for a new slot.

Product-layer slots belong to the host; no plugin registers with them:

| Slot | Implementation |
|---|---|
| `tspp-extension` (`.tspp` sources and `.d.tspp` declarations) | `compiler/tspp/files.ts` |
| `module-resolution` (`.tspp`/`.d.tspp` resolution, `tsppTypes`, the `tspp-types` condition) | `compiler/tspp/files.ts` |
| `project-configuration` (project configuration discovery, source membership, references, cache identity, and build/watch host propagation) | `compiler/tspp/configuration.ts`, `server/tspp/configuration.ts` |
| `declaration-output` (a compatible `.d.ts` beside each `.d.tspp`, and which of them a project reads) | `compiler/tspp/emit.ts`, `compiler/tspp/files.ts`, `compiler/tspp/registry.ts` |
| `command-line` (branding, plugins from tsppconfig, one-shot compilations that wait for rebuilders and analyzers) | `compiler/tspp/commandLine.ts` |
| `plugin-host` (the registry, plugin activation in tsserver) | `compiler/tspp/registry.ts`, `server/tspp/project.ts` |

## Language server modification rules

`packages/language-server` is derived from typescript-language-server 6.0.1 and follows
the core's rules against its own baseline, the `tspp-lsp-baseline` tag: every change to
an upstream file under `src/` is a call site marked `// TSPP-SLOT(<slot>)`, the logic
lives in `src/tspp/`, and upstream code keeps its structure. Extra data goes in side
tables there, as the plugin set of a spawn does beside its options. Tests are not
counted.

`node scripts/core-diff.mjs --target lsp` (`pnpm lsp-diff`) reports the drift and CI runs
it with `--check` (`pnpm lsp-diff:check`), with the same failures as the core's and its
own budget in the script. The language server's slots belong to the host:

| Slot | What it does | Implementation |
|---|---|---|
| `tspp-language` | The `tspp` language id, the `.tspp` extension, hover code blocks, and watched files | in place |
| `plugin-set-routing` | One tsserver per plugin set, and the arguments that confine each to its set | `src/tspp/tsServer.ts`, `src/tspp/pluginSetRouting.ts`, `src/tspp/pluginSets.ts` |
| `client-commands` | Command ids that do not collide with VS Code's built-in TypeScript commands | `src/tspp/lspServer.ts` |
| `project-init-guard` | Code actions and semantic tokens answer nothing while a project initializes | `src/tspp/lspServer.ts` |
| `process-lifetime` | Process handlers removed again on shutdown | `src/tspp/lspServer.ts` |
| `branding` | The command name, the temporary directory, `--clientProcessId`, and the TypeScript version of a ts-plus-plus package | `src/tspp/version.ts` and in place |
| `diagnostic-tags` | TS7027 is not tagged unnecessary, since its span covers comments | in place |

## Current process boundary

Compiler syntax registration is process-wide because the upstream TypeScript
parser is process-global, so the process is the isolation boundary: a project's
plugin set decides which process serves it, and feature packages themselves must
not work around this with globals.

- **Command line.** Each project of a build gets its own plugin set: `tspp --compile -b` makes a
  project's plugins the active ones when it creates the project's program, and again
  when analyzers run on that program after the build.
- **Language server.** `PluginSetRoutingTsServer`
  (`packages/language-server/src/tspp/pluginSetRouting.ts`) looks like one tsserver
  to the client and runs one per plugin set behind it. A file goes to the server of the
  project tsserver would choose for it, read with the compiler's own config parsing
  (`pluginSets.ts`); only `"tspp": true` entries count. A server starts when a file of
  its set first opens and stops a minute after its last file closes unless it is the
  only one. When a config edit changes a project's plugins, its open files move to the
  new set's server. If one server crashes, the client restarts all of them.
- **tsserver.** A server still reads configs that are not its files' projects: it
  loads referencing projects to find references, and it reloads an edited config
  before the host can move the files. So the host passes `--tsppPluginSet <names>`
  and `enableTSPPPlugin` refuses any other feature plugin. A tsserver started
  without the argument, as by another editor's own integration, still accumulates
  every plugin it meets.
- **VS Code extension host.** Hovers and preview commands build programs in the
  extension host, with one compiler instance per plugin set.

The boundary has consequences across plugin sets:

- Find references and rename answer from the requested file's server, so they do
  not see uses in projects of another plugin set.
- A project that references one with a different plugin set reads the referenced
  sources with its own plugins in the editor, unless
  `disableSourceOfProjectReferenceRedirect` makes it read the built declarations,
  as the command line does.
- A file that two projects of different plugin sets both contain goes to the
  server of the one found first.
- Without a `typescript.js` next to tsserver, or with `useSyntaxServer: "always"`,
  there is one server. Without the compiler the plugin sets cannot be read and
  plugins accumulate; a syntax server never loads a project, so none activate.

`packages/language-server/src/tspp-plugin-isolation.test.ts` drives real tsservers
through the language server to hold this boundary.
