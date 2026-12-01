---
name: tspp-type-computation
description: Write or troubleshoot TS++ type-level let and match, type constructors, higher-kinded types, and dependent types.
---

# Type Computation

Enable `ts-plus-plus/plugins/type-computation`. This plugin includes both higher-kinded and dependent types. Check types and kinds with the existing TS++ build. `match` has three forms: type-level `match T { Pattern: Result }`, the expression `match descriptor { Pattern => result }` here, and the value-level `match value { Ctor(x) => result }` of nominal-types. An expression `match` is a type match when an arm is written as a type other than a bare name; write a named type alone in parentheses, as `(Date) => ...`, since `Date => ...` is a constructor pattern.

```ts
type Identity = <T> =>> T;
type Apply<F: Type => Type, A> = F<A>;
type Box = <T> =>> { value: T };
type Boxed = Apply<Box, number>;
type Two: Nat = NatAdd<Succ<Zero>, Succ<Zero>>;
```

Type-level `let Name = Value in Body` introduces a lexical binding. `match T { Pattern: Result, _: Fallback }` performs ordered, non-distributive structural matching; patterns support `infer` and `_`. `<T> =>> Body` constructs an applicable type function. `Type` is `Type0`, and universes are non-cumulative. Dependent types support built-in Pi types, naturals, booleans, equality, Sigma types, and related terms; a Pi type is a function type such as `(n: Nat) => Vec<n>` or `<A>(value: A) => A` (the earlier `->` and `{A: K}` are gone), and a parameter `(A: Type)` passes the type at run time as its `reify` descriptor, in a signature type or directly in a function's, method's, or arrow function's parameters (not a constructor's); declarations or imports with the same names shadow the built-ins. Terms without a TypeScript representation lower to `unknown` with a warning that only the kernel checks them.

`reify T` produces a descriptor of type `Reified<T>`, which only the compiler can make. An expression `match` on a descriptor, such as `match reify T { number => 1, _ => 0 }`, selects a branch at compile time and emits only that branch; it must end with `_`. On a descriptor of a type parameter, such as `(A: Type)`, it branches at run time on primitive and literal patterns and refines `A` to `A & Pattern` in each arm. With `nominal-types`, a descriptor field is matched in a constructor pattern as `Pack(reify number, value) => ...`: the other fields see the proven type, and a failed test falls through to the next arm like a failed guard. Use **TS++: Show MLTT Normal Forms** in the editor to inspect checked terms. Consult the [plugin documentation](https://github.com/tspp-lang/tspp/blob/v0.3.0/packages/plugins/type-computation/README.md), [type computation examples](https://github.com/tspp-lang/tspp/tree/v0.3.0/packages/examples/08-type-computation), and [dependent type examples](https://github.com/tspp-lang/tspp/tree/v0.3.0/packages/examples/10-dependent-types).
