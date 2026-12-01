import { markGenerated } from "@tspp/plugin-sdk";
import type { TSPPDiagnosticProvider, TSPPSyntaxExtension, TSPPTypeScript } from "@tspp/plugin-sdk/compiler";
import type * as TS from "typescript-upstream";

import { fileDeclaredNames } from "./dependent";
import { reifiedTypeProperty } from "./descriptor";
import type { TypeSyntaxModel } from "./kinds";

/**
 * A function, method, or arrow function that takes a type at run time, as `(A: Type, value: A) => ...`, is lowered as a
 * signature type that does: `A` becomes a type parameter, which the parameters after it and the body name, and the
 * parameter `A` takes its descriptor, `Reified<A>`, which callers pass with `reify` and from which a call infers `A`.
 */
export function createSignatureLowering(ts: TSPPTypeScript, model: TypeSyntaxModel): NonNullable<TSPPSyntaxExtension["lowerSignature"]> {
    return (signature, { factory, sourceText }) => {
        const declared = fileDeclaredNames(model, sourceText);
        const taken = new Set(signature.typeParameters?.map(parameter => ts.idText(parameter.name)));
        const isTypeBinder = (parameter: TS.ParameterDeclaration): parameter is TS.ParameterDeclaration & { readonly name: TS.Identifier; readonly type: TS.TypeReferenceNode; } => {
            const type = parameter.type;
            if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.questionToken || parameter.initializer) return false;
            if (!type || !ts.isTypeReferenceNode(type) || type.typeArguments || !ts.isIdentifier(type.typeName)) return false;
            const universe = ts.idText(type.typeName);
            return /^Type\d*$/.test(universe) && !declared.has(universe) && !taken.has(ts.idText(parameter.name));
        };
        if (!signature.parameters.some(isTypeBinder)) return undefined;
        const typeParameters: TS.TypeParameterDeclaration[] = [];
        const parameters = signature.parameters.map(parameter => {
            if (!isTypeBinder(parameter)) return parameter;
            const name = ts.idText(parameter.name);
            typeParameters.push(markGenerated(ts, factory.createTypeParameterDeclaration(/*modifiers*/ undefined, name), parameter.pos));
            const lowered = factory.createParameterDeclaration(parameter.modifiers, /*dotDotDotToken*/ undefined, parameter.name, /*questionToken*/ undefined, descriptor(name, parameter.type));
            return ts.setTextRange(lowered, parameter);
        });
        return { typeParameters: [...signature.typeParameters ?? [], ...typeParameters], parameters };

        /** `Reified<A>` in place of the authored `Type`, as a signature type lowers it; it keeps the authored range. */
        function descriptor(name: string, authored: TS.TypeReferenceNode): TS.TypeNode {
            const represented = factory.createTypeReferenceNode(name);
            const property = (key: string, type: TS.TypeNode) => factory.createPropertySignature(/*modifiers*/ undefined, key, /*questionToken*/ undefined, type);
            const node = factory.createTypeLiteralNode([
                property("kind", factory.createLiteralTypeNode(factory.createStringLiteral("type"))),
                property("text", factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)),
                property(reifiedTypeProperty, represented),
            ]);
            markGenerated(ts, node, authored.pos);
            // The checker scans the token after a referenced name, as for every lowered reference.
            ts.setTextRange(represented.typeName, { pos: -1, end: authored.pos });
            ts.setTextRange(node, authored);
            model.descriptorTypes.set(node, represented);
            model.signatureBinders.add(node);
            model.authored.set(node, authored.typeName.end - ts.idText(authored.typeName as TS.Identifier).length);
            return node;
        }
    };
}

const unsupportedBinderCode = 19128;

/**
 * A parameter `(A: Type)` that could not be lowered, which would otherwise surface as `A` being a value where a type is
 * expected: a constructor's, which has no type parameters to add, or one that is optional, rest, defaulted, destructured,
 * or named like a type parameter the function already has.
 */
export function createSignatureDiagnostics(ts: TSPPTypeScript, model: TypeSyntaxModel): TSPPDiagnosticProvider {
    return {
        id: "runtime-type-parameters",
        getSemanticDiagnostics(sourceFile) {
            if (!/\bType\d*\b/.test(sourceFile.text)) return [];
            const declared = fileDeclaredNames(model, sourceFile.text);
            const found: TS.Diagnostic[] = [];
            const visit = (node: TS.Node): void => {
                if (ts.isParameter(node) && node.type && ts.isTypeReferenceNode(node.type) && !node.type.typeArguments && ts.isIdentifier(node.type.typeName)
                    && /^Type\d*$/.test(ts.idText(node.type.typeName)) && !declared.has(ts.idText(node.type.typeName))
                    && !model.signatureBinders.has(node.type) && ts.isFunctionLike(node.parent) && !ts.isFunctionTypeNode(node.parent) && !ts.isConstructorTypeNode(node.parent)) {
                    const start = node.type.getStart(sourceFile);
                    found.push({
                        category: ts.DiagnosticCategory.Error,
                        code: unsupportedBinderCode,
                        file: sourceFile,
                        start,
                        length: node.type.end - start,
                        messageText: ts.isConstructorDeclaration(node.parent)
                            ? "A constructor has no type parameters of its own, so it cannot take a type at run time. Make the class generic, as in 'class Box<A>', and take 'A: Reified<A>'."
                            : "A parameter that takes a type at run time is a required parameter with a plain name that no type parameter of the function already has, as in '(A: Type, value: A)'.",
                    });
                }
                ts.forEachChild(node, visit);
            };
            visit(sourceFile);
            return found;
        },
    };
}
