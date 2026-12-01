import type { TSPPSyntaxCursor, TSPPTypeScript } from "./compiler";
import type * as TS from "typescript-upstream";

/**
 * Whether the arms of a `match` body, at its `{`, match types rather than values. The value-level `match` of
 * `nominal-types` and the type-level one of `type-computation` share the keyword, so they must agree on this without
 * types, before either lowers: the answer only depends on how the arms are written.
 *
 * A value pattern is a constructor name, `Some(x)`, `A | B`, or `_`, followed by `if` or `=>`. An arm whose pattern is
 * any other type, such as `number`, `"a"`, `Array<infer E>`, or `(Date)`, makes the body a type match, wherever it is.
 * A body whose patterns are all bare names, such as `match color { Red => 1, Green => 2 }`, matches values; a type
 * match of named types alone writes one in parentheses, as `(Date)`.
 */
export function startsTypePatternArms(ts: TSPPTypeScript, cursor: TSPPSyntaxCursor): boolean {
    const kinds = ts.SyntaxKind;
    const isBareName = (type: TS.TypeNode): boolean =>
        ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments
        || ts.isUnionTypeNode(type) && type.types.every(isBareName);
    return cursor.lookAhead(() => {
        if (!cursor.parseOptional(kinds.OpenBraceToken)) return false;
        while (cursor.token() !== kinds.CloseBraceToken && cursor.token() !== kinds.EndOfFileToken) {
            // A value pattern never starts with `(`, which TypeScript would read as a function type before `=>`.
            if (cursor.token() === kinds.OpenParenToken) return true;
            if (!isBareName(cursor.parseType())) return true;
            if (!cursor.parseOptional(kinds.EqualsGreaterThanToken)) return false;
            cursor.parseAssignmentExpression();
            if (!cursor.parseOptional(kinds.CommaToken) && !cursor.parseOptional(kinds.SemicolonToken)) return false;
        }
        return false;
    });
}
