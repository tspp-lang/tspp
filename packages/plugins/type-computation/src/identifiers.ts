import { identifierSource } from "@tspp/plugin-sdk";

export { identifierSource, nameEnd } from "@tspp/plugin-sdk";

/** Text that is exactly one identifier. Every pattern built from `identifierSource` needs the `u` flag. */
export const identifierPattern = new RegExp(String.raw`^${identifierSource}$`, "u");

/** An identifier at the start of the text. */
export const leadingIdentifier = new RegExp(String.raw`^${identifierSource}`, "u");

/** Text that begins as an identifier does. */
export const identifierStart = /^[\p{ID_Start}_$]/u;
