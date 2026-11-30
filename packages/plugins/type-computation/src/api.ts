// The API type-computation publishes under `type-computation/type-patterns` (see `provides` in the manifest).
// Dependents declare type-computation in `requires` or `optionalDependencies`, read the API with
// `context.dependencies.get`, and import these types with `import type` from `@tspp/plugin-type-computation/api`.
import type { TSPPSyntaxCursor } from "@tspp/plugin-sdk/compiler";
import type * as TS from "typescript-upstream";

export const typePatternsAPIName = "type-computation/type-patterns";

/**
 * Tests a runtime type descriptor against a type pattern inside syntax of another plugin, as a field pattern
 * `Pack(reify number, value)` of a `match` on data does.
 */
export interface TypePatternsAPI {
    /** Whether a pattern on a descriptor, `reify T`, starts at the cursor. */
    isPatternStart(cursor: TSPPSyntaxCursor): boolean;
    /** Parses `reify T` at the cursor and returns the type pattern `T`. */
    parsePattern(cursor: TSPPSyntaxCursor): TS.TypeNode;
    /**
     * `match descriptor { pattern => matched, _ => otherwise }`, lowered as type-computation lowers it while parsing, so
     * that `matched` is checked with the described type refined by the pattern and emitted as a run-time test when the
     * type is known only then. Each node must be new, as a pattern parsed again for a second `match` is: generated
     * ones get empty ranges where the `match` is written.
     */
    createMatch(factory: TS.NodeFactory, descriptor: TS.Expression, pattern: TS.TypeNode, matched: TS.Expression, otherwise: TS.Expression): TS.Expression;
}
