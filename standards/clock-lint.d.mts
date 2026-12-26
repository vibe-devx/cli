/** Why a test file's source breaks the date rule, or null. */
export function clockLint(source: string): string | null;

/** The paths of a list file: one per line, `#` starts a comment (a new path says why after it). */
export function listedSleeps(text: string): Set<string>;

/** Why a test file fails the sleep rule, or null. A listed path passes. */
export function sleepLint(file: string, source: string, listed: ReadonlySet<string>): string | null;
