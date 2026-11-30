# TS++ Features & Plugin Catalog

TS++ extends TypeScript with modern language features through **isolated feature capsules** powered by [`@tspp/plugin-sdk`](file:///e:/Repos/ts-plus-plus/packages/plugin-sdk). Rather than accumulating intrusive modifications in the upstream TypeScript-derived core, every feature is encapsulated as an independent plugin owning its syntax, type checking, AST lowering, editor diagnostics, and language-service contributions.

Features are opt-in and composable via `tsppconfig.json` (`compilerOptions.plugins`).

---

## Overview Matrix

| Feature Capsule | Package Name | Status | Key Capabilities | Example Project |
| :--- | :--- | :--- | :--- | :--- |
| [**Advanced Classes**](#1-advanced-classes) | `ts-plus-plus/plugins/advanced-classes` | Stable | `field` backing storage, `object` singletons, `data class`, `with` copy expressions, `sealed class`, `final class` & methods, multiple inheritance | [`03-advanced-classes`](file:///e:/Repos/ts-plus-plus/packages/examples/03-advanced-classes) |
| [**Modern Syntax**](#2-modern-syntax) | `ts-plus-plus/plugins/modern-syntax` | Stable | `let ... in ...` expressions, `do { ... }` blocks, completion-valued bodies, `def` deep-readonly declarations, `use <-` trailing closures | [`01-modern-syntax`](file:///e:/Repos/ts-plus-plus/packages/examples/01-modern-syntax) |
| [**Formal Verification**](#3-formal-verification) | `ts-plus-plus/plugins/formal-verification` | Stable | SMT/Z3 automated theorem proving, `requires`/`ensures` contracts, `assert:`/`assume:` proof points, `invariant:` loop and class invariants, refinement types | [`12-formal-verification`](file:///e:/Repos/ts-plus-plus/packages/examples/12-formal-verification) |
| [**Nominal Types & ADTs**](#4-nominal-types--algebraic-data-types) | `ts-plus-plus/plugins/nominal-types` | Stable | Zero-cost `newtype` nominal abstractions, tagged union `data` declarations, exhaustive pattern `match` expressions with guards | [`05-nominal-types`](file:///e:/Repos/ts-plus-plus/packages/examples/05-nominal-types), [`06-newtype-consumer`](file:///e:/Repos/ts-plus-plus/packages/examples/06-newtype-consumer) |
| [**Type Cube**](#5-type-cube) | `ts-plus-plus/plugins/type-computation` | Stable | Full Barendregt Lambda Cube: Higher-Kinded Types (`Type => Type`), Dependent Types (Martin-Löf Type Theory), type-level `let`/`match`, `<T> =>> Body` constructors, `reify`, `match` on type descriptors | [`08-type-computation`](file:///e:/Repos/ts-plus-plus/packages/examples/08-type-computation), [`09-higher-kinded-types`](file:///e:/Repos/ts-plus-plus/packages/examples/09-higher-kinded-types), [`10-dependent-types`](file:///e:/Repos/ts-plus-plus/packages/examples/10-dependent-types) |
| [**Static Interface Members**](#6-static-interface-members) | `ts-plus-plus/plugins/static-interface-members` | Stable | Static-side contracts in interfaces (`static deserialize(): this`), typeclasses, static factories enforced on implementing classes | [`04-static-interface-members`](file:///e:/Repos/ts-plus-plus/packages/examples/04-static-interface-members) |
| [**Compile-Time Macros**](#7-compile-time-macros) | `ts-plus-plus/plugins/macros` | Stable | Asynchronous compile-time AST macros, hygienic quasiquoting (`$()`), macro expansion budgeting, IDE preview | [`13-macros`](file:///e:/Repos/ts-plus-plus/packages/examples/13-macros) |
| [**Operator Sections**](#8-operator-sections) | `ts-plus-plus/plugins/operator-sections` | Stable | Placeholder-based partial application using `_` (e.g., `(_ + 1)`, `(10 - _)`, `values.map(_ * 2)`) | [`02-operator-sections`](file:///e:/Repos/ts-plus-plus/packages/examples/02-operator-sections) |
| [**Algebraic Effects**](#9-algebraic-effects) | `ts-plus-plus/plugins/algebraic-effects` | Preview | `effect` declarations, `perform`, `handle ... in`, effect clauses (`/ { A, B }`), zero-overhead capability passing, `suspend` operations with one-shot continuations | [`11-algebraic-effects`](file:///e:/Repos/ts-plus-plus/packages/examples/11-algebraic-effects) |

---

## Detailed Feature Specifications

### 1. Advanced Classes

* **Plugin**: [`ts-plus-plus/plugins/advanced-classes`](file:///e:/Repos/ts-plus-plus/packages/plugins/advanced-classes)
* **Example**: [`packages/examples/03-advanced-classes`](file:///e:/Repos/ts-plus-plus/packages/examples/03-advanced-classes)
* **Description**: Modern object-oriented programming extensions designed to eliminate boilerplate and enforce class hierarchy encapsulation.

**Features**:

* **`field` Property Syntax**: Semi-automatic property declaration with an implicit backing field (`field`) and custom `get()`/`set()` accessors.
* **`object` Singleton Declarations**: First-class singleton instances that also serve as their own type definitions (`object AppConfig { ... }`).
* **`data class`**: Primary constructor syntax with auto-synthesized `copy()`, structural `equals()`, and pretty `toString()`.
* **`with` Expressions**: Non-destructive copy expression for data classes and objects (`with(point, { x: 10 })`).
* **`sealed class`**: Closed type hierarchies restricted to inheritance within the declaring file, enabling full Algebraic Data Types (ADTs) when combined with `object` and `data class`.
* **`final class` & `final` Methods**: Compile-time prevention of subclassing and method overrides.
* **Multiple Inheritance**: `class C extends A, B` initializes each base with `super({ A: [x], B: [y] })`. All arguments evaluate once before constructors run in the map's written order on one shared instance; `super[A].method()` selects a base explicitly. Copied bases share private fields, static fields, and `instanceof` with the original; duplicate members remain errors. Mapped bases must be eligible top-level `.tspp` classes of the compilation, while legacy no-constructor/`super(args)` classes retain their ordinary first-base path. Prototype reflection on affected classes and instances is restricted; see the [plugin guide](../packages/plugins/advanced-classes/README.md#multiple-inheritance) for the exact scope.

```typescript
sealed abstract class NetworkResult {
  abstract describe(): string;
  final isTerminal(): boolean { return this !== Loading; }
}

object Loading extends NetworkResult {
  describe() { return "Loading..."; }
}

data class Success(payload: string) extends NetworkResult {
  describe() { return `Data: ${this.payload}`; }
}
```

---

### 2. Modern Syntax

* **Plugin**: [`ts-plus-plus/plugins/modern-syntax`](file:///e:/Repos/ts-plus-plus/packages/plugins/modern-syntax)
* **Example**: [`packages/examples/01-modern-syntax`](file:///e:/Repos/ts-plus-plus/packages/examples/01-modern-syntax)
* **Description**: Value-level functional syntax ergonomics.

**Features**:

* **`let ... in ...` Expressions**: Lexically scoped local expression bindings (`const total = let a = 1, b = 2 in a + b;`).
* **`do { ... }` Blocks**: Multi-statement expression blocks whose completion value is returned.
* **Completion-Valued Function Bodies**: Functions and methods declared with `do { ... }` where the final expression is implicitly returned.
* **`def` Deep-Readonly Bindings**: Immutability by default for values, emitting as standard JS `const`.
* **`use <-` Trailing Closures**: Cleaner syntax for passing callbacks and resource cleanup blocks.

```typescript
const greeting = do {
  const name = "TS++";
  `Hello from ${name}`;
};

function add(a: number, b: number): number do {
  a + b;
}
```

---

### 3. Formal Verification

* **Plugin**: [`ts-plus-plus/plugins/formal-verification`](file:///e:/Repos/ts-plus-plus/packages/plugins/formal-verification)
* **Example**: [`packages/examples/12-formal-verification`](file:///e:/Repos/ts-plus-plus/packages/examples/12-formal-verification)
* **Description**: Automated formal verification integrated directly into the type-checking pipeline, powered by an isolated Z3 SMT solver worker.

**Features**:

* **Function Contracts**: `requires` (preconditions) and `ensures` (postconditions) checked symbolically at introduction and call sites.
* **Proof Points**: `assert:` proof obligations and trusted `assume:` facts.
* **Loop Invariants**: `invariant:` annotations generating initialization and inductive preservation obligations.
* **Class Invariants**: `class C with { invariant: ...; }` over private fields, established by constructors and preserved by every method exit and throw; method `requires` are checked where the receiver's class is evident from the syntax.
* **Refinement Types**: Types refined by predicates (e.g. `type Positive = bigint with { predicate: value > 0n; };`).
* **Arithmetic Models**: Explicit selection between `mathematical-real` and `safe-integer` models to guarantee absence of overflow/division-by-zero.
* **IDE Artifact View**: Visual inspection of generated SMT-LIB scripts and obligation statuses in VS Code.

```typescript
function divide(a: bigint, b: bigint): bigint
  requires b !== 0n
  ensures result * b <= a
{
  return a / b;
}
```

---

### 4. Nominal Types & Algebraic Data Types

* **Plugin**: [`ts-plus-plus/plugins/nominal-types`](file:///e:/Repos/ts-plus-plus/packages/plugins/nominal-types)
* **Examples**: [`packages/examples/05-nominal-types`](file:///e:/Repos/ts-plus-plus/packages/examples/05-nominal-types), [`packages/examples/06-newtype-consumer`](file:///e:/Repos/ts-plus-plus/packages/examples/06-newtype-consumer)
* **Description**: Strong typing abstractions that prevent primitive obsession without runtime performance cost.

**Features**:

* **`newtype` Declarations**: Zero-allocation nominal type wrappers (`newtype UserId = string`). Subtypes are assignable to underlying types, but not vice-versa without explicit constructor calls.
* **Algebraic `data` Tagged Unions**: Nominal sum types with typed variant constructors.
* **`match` Expressions**: Exhaustive pattern matching over `data` constructors with positional destructuring, `if` guards, and `_` fallbacks.

```typescript
newtype UserId = string;
newtype OrderId = string;

data Option<T> = Some(value: T) | None;

const message = match (opt) {
  Some(val) => `Found: ${val}`,
  None => "Nothing here",
};
```

---

### 5. Type Cube

* **Plugin**: [`ts-plus-plus/plugins/type-computation`](file:///e:/Repos/ts-plus-plus/packages/plugins/type-computation)
* **Examples**: [`08-type-computation`](file:///e:/Repos/ts-plus-plus/packages/examples/08-type-computation), [`09-higher-kinded-types`](file:///e:/Repos/ts-plus-plus/packages/examples/09-higher-kinded-types), [`10-dependent-types`](file:///e:/Repos/ts-plus-plus/packages/examples/10-dependent-types)
* **Description**: Full-spectrum type system embodying the Barendregt Lambda Cube — unifying polymorphism, Higher-Kinded Types (HKT), and Dependent Types (Martin-Löf Type Theory) into a single computational kernel.

**Features**:

* **Higher-Kinded Types (HKT)**: Kind annotations (`F: Type => Type`), first-class generic interface references, and kind polymorphism.
* **Anonymous Type Constructors**: `<T> =>> Body` expressions that can be passed directly as type arguments.
* **Dependent Types**: Pi types (`(n: Nat) => Vec<n>`), Sigma types, and indexed type families.
* **Type-level `let` & `match`**: Lexical type bindings and ordered, non-distributive structural type matching.
* **`reify` & `match` on descriptors**: Compile-time reflection producing serialized descriptors, and a `match` whose arms are type patterns selects a branch based on the described type.

```typescript
type Functor<F: Type => Type> = {
  map<A, B>(fa: F<A>, fn: (a: A) => B): F<B>;
};

type Vec<N: Nat, T> = <N: Nat> =>> ...;
```

---

### 6. Static Interface Members

* **Plugin**: [`ts-plus-plus/plugins/static-interface-members`](file:///e:/Repos/ts-plus-plus/packages/plugins/static-interface-members)
* **Example**: [`packages/examples/04-static-interface-members`](file:///e:/Repos/ts-plus-plus/packages/examples/04-static-interface-members)
* **Description**: Enforces static-side constructor and factory contracts on classes implementing interfaces.

**Features**:

* **Static Interface Contracts**: Declare `static` methods in interfaces that classes must implement.
* **Factory Pattern Enforcement**: Require classes to implement `static create(...)` or `static deserialize(...)`.
* **Clean Boundary**: Static members do not pollute instance types; they are strictly checked during class `implements` verification.

```typescript
interface Serializable {
  static deserialize(json: string): this;
  serialize(): string;
}

class User implements Serializable {
  static deserialize(json: string): User { /* ... */ }
  serialize(): string { /* ... */ }
}
```

---

### 7. Compile-Time Macros

* **Plugin**: [`ts-plus-plus/plugins/macros`](file:///e:/Repos/ts-plus-plus/packages/plugins/macros)
* **Example**: [`packages/examples/13-macros`](file:///e:/Repos/ts-plus-plus/packages/examples/13-macros)
* **Description**: Programmatic compile-time metaprogramming for AST inspection and code generation.

**Features**:

* **Macro Expansion**: Write macros in TypeScript that transform code at compile time.
* **Hygienic Quasiquotes**: Generate new AST trees safely using `$()` interpolation.
* **Sandbox & Budgets**: Sandboxed execution with timeout and recursion budgets to ensure compiler stability.
* **IDE Previews**: Inspect expanded macro code directly in VS Code.

---

### 8. Operator Sections

* **Plugin**: [`ts-plus-plus/plugins/operator-sections`](file:///e:/Repos/ts-plus-plus/packages/plugins/operator-sections)
* **Example**: [`packages/examples/02-operator-sections`](file:///e:/Repos/ts-plus-plus/packages/examples/02-operator-sections)
* **Description**: Functional placeholder-based partial application inspired by Haskell and Scala.

**Features**:

* **Placeholder Syntax (`_`)**: Write terse functional transforms like `(_ + 1)`, `(10 - _)`, `(_ * 2 + 1)`.
* **Zero Runtime Overhead**: Lowered directly at parse time into standard JavaScript arrow functions.

```typescript
const numbers = [1, 2, 3];
const doubled = numbers.map(_ * 2);
const filtered = numbers.filter(_ > 1);
```

---

### 9. Algebraic Effects

* **Plugin**: [`ts-plus-plus/plugins/algebraic-effects`](file:///e:/Repos/ts-plus-plus/packages/plugins/algebraic-effects)
* **Example**: [`packages/examples/11-algebraic-effects`](file:///e:/Repos/ts-plus-plus/packages/examples/11-algebraic-effects)
* **Description**: Direct-style effects that compile to a hidden capability parameter and plain method calls. Operations marked `suspend` hand their handler a one-shot continuation, for asynchronous code without `async`.

**Features**:

* **Effect Clauses**: A function lists what it needs after its parameters: `function f(x: string) / { Logger, Config }: number`.
* **Handlers**: `handle E { ... } in { ... }` gives an effect its meaning, chains with `in handle`, and maps the value with a `return` clause.
* **Zero Runtime Overhead**: `perform Logger.info(x)` becomes `$effects.Logger.info(x)`, with no generators and no allocation per call.
* **Suspension**: `suspend` operations are handled by `control` clauses that take the continuation `k`; functions that may suspend compile to generators, and a `handle` with `control` clauses promises its value.

```typescript
effect Logger { info(message: string): void; }

function greet(name: string) / Logger: string {
  perform Logger.info(`greeting ${name}`);
  return `Hello ${name}`;
}

const text = handle Logger {
  info: message => console.log(message),
} in {
  greet("Ada");
};
```

See the [package README](file:///e:/Repos/ts-plus-plus/packages/plugins/algebraic-effects/README.md) for the rules and limits.

---

## Enabling Feature Plugins

To enable any feature in a TS++ project, declare it under `compilerOptions.plugins` in `tsppconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "strict": true,
    "plugins": [
      { "name": "ts-plus-plus/plugins/advanced-classes", "tspp": true },
      { "name": "ts-plus-plus/plugins/modern-syntax", "tspp": true },
      { "name": "ts-plus-plus/plugins/operator-sections", "tspp": true }
    ]
  },
  "include": ["src/**/*.tspp"]
}
```

Both the command-line compiler (`tspp`) and the language server (`tsppserver`) automatically discover and activate declared capsules in dependency order.
