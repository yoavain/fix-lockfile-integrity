import traverse from "traverse";
import pLimit from "p-limit";
import fs from "fs";
import * as prettier from "prettier";
import { detectJsonStyle } from "./jsonUtils";
import { logger } from "./logger";
import pc from "picocolors";
import { FixLockFileResult } from "./types";
import { isRegistrySupported, upgradeToHttps } from "./registries";

const MAX_CONCURRENT_PROMISES: number = 4;
const MODE_MODULES_PREFIX: string = "node_modules/";
const ALIAS_PREFIX: string = "npm:";
const SHA1_PREFIX: string = "sha1-";
const SHA512_PREFIX: string = "sha512-";
const SINGLE_SHA512: RegExp = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const UNVERIFIABLE_PREFIXES: Array<string> = ["sha384-", "sha256-"]; // stronger than sha1, and the registry does not return them


// Prettier config
const prettierInitialConfig: prettier.Options = {
    parser: "json",
    printWidth: 0 // to always have new lines
};

// A package that can hold the sha1 of a lock file entry
type Candidate = { registry: URL, packageName: string, packageVersion: string };

type NPMJS_METADATA_PARTIAL = { dist: { integrity: string, shasum?: string } };

export const formHashApiUrl = (registry: URL, packageName: string, packageVersion: string) => {
    // The lock file controls the name and the version.
    // The "./" prefix keeps a name such as "//host" or "https://host" from replacing the registry host.
    // The encoding keeps a version such as "../other/1.0.0" from selecting another package
    const integrityUrlPath: string = `./${packageName}/${encodeURIComponent(packageVersion)}`;
    return new URL(integrityUrlPath, registry);
};

export class IntegrityMismatchError extends Error {
    constructor(url: URL, algorithm: "sha1" | "sha512") {
        super(`The ${algorithm} of the lock file does not match the registry: ${url.toString()}`);
        this.name = "IntegrityMismatchError";
    }
}

/**
 * Returns the base64 hashes of one algorithm
 *
 * @param integrity     integrity value. It can hold more than one hash, separated by whitespace. A hash can end with "?" and options
 * @param prefix        prefix of the algorithm
 */
const getHashes = (integrity: string, prefix: string): Array<string> => {
    return integrity.split(/\s+/)
        .filter((hash: string) => hash.startsWith(prefix))
        .map((hash: string) => hash.substring(prefix.length).split("?")[0]);
};

/**
 * Checks a sha1 integrity (base64) against the shasum of the registry (hex)
 *
 * @param integrity     integrity from the lock file
 * @param shasum        shasum from the registry
 */
const isSameSha1 = (integrity: string, shasum: string): boolean => {
    return getHashes(integrity, SHA1_PREFIX).some((hash: string) => Buffer.from(hash, "base64").toString("hex") === shasum.toLowerCase());
};

/**
 * Checks that the registry does not contradict a sha512 of the lock file. An integrity without a sha512 has nothing to contradict
 *
 * @param oldIntegrity      integrity from the lock file
 * @param newIntegrity      integrity from the registry
 */
const isSameSha512 = (oldIntegrity: string, newIntegrity: string): boolean => {
    const oldHashes: Array<string> = getHashes(oldIntegrity, SHA512_PREFIX);
    const newHashes: Array<string> = getHashes(newIntegrity, SHA512_PREFIX);
    return oldHashes.length === 0 || oldHashes.some((hash: string) => newHashes.includes(hash));
};

/**
 * Checks if a fix would drop a strong hash that nothing verified. A sha512 is stronger, so an entry with a sha512 does not need the check
 *
 * @param integrity     integrity from the lock file
 */
const hasUnverifiableHash = (integrity: string): boolean => {
    return getHashes(integrity, SHA512_PREFIX).length === 0 && UNVERIFIABLE_PREFIXES.some((prefix: string) => getHashes(integrity, prefix).length > 0);
};

const decodeCredential = (value: string): string => {
    try {
        return decodeURIComponent(value);
    }
    catch (e) {
        return value;
    }
};

/**
 * Moves the credentials of a URL to a header. "fetch" rejects a URL that holds credentials, and a log line must not show them.
 * The header is for HTTPS only, because HTTP would expose the credentials to the network
 *
 * @param url       URL that can hold a username and a password
 */
const extractCredentials = (url: URL): { url: URL, headers: Record<string, string> } => {
    const cleanUrl: URL = new URL(url.href);
    cleanUrl.username = "";
    cleanUrl.password = "";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (url.protocol === "https:" && (url.username || url.password)) {
        const credentials: string = `${decodeCredential(url.username)}:${decodeCredential(url.password)}`;
        headers.Authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
    }
    return { url: cleanUrl, headers };
};

/**
 * Fetches for sha512 integrity for a package version
 *
 * @param registry          registry
 * @param packageName       package name
 * @param packageVersion    package version
 * @param oldIntegrity      sha1 integrity from the lock file. When given, the registry must hold the same sha1, and the same sha512 if there is one
 * @throws IntegrityMismatchError when the registry holds another sha1 or sha512
 */
export const getIntegrity = async (
    registry: URL,
    packageName: string,
    packageVersion: string,
    oldIntegrity?: string
): Promise<string | undefined> => {
    const { url, headers } = extractCredentials(formHashApiUrl(registry, packageName, packageVersion));
    let response: globalThis.Response;
    try {
        response = await fetch(url, { headers });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`${pc.red("Error retrieving response from API:")} ${pc.blue(url.toString())} - ${pc.red(message)}`);
        return undefined;
    }

    if (response.status < 200 || response.status >= 300) {
        logger.warn(`${pc.red("Received")} ${pc.blue(response.status)} ${pc.red("response from API:")} ${pc.blue(url.toString())}`);
        return undefined;
    }

    let body: NPMJS_METADATA_PARTIAL;
    try {
        body = await response.json() as NPMJS_METADATA_PARTIAL;
    }
    catch (error) {
        logger.warn(`${pc.red("Unable to parse JSON from API response:")} ${pc.blue(url.toString())}`);
        return undefined;
    }

    // npm accepts a package that matches any sha512 of an entry. Therefore a second hash from the registry must not reach the lock file
    const integrity: unknown = body?.dist?.integrity;
    if (typeof integrity !== "string" || !SINGLE_SHA512.test(integrity)) {
        logger.warn(`${pc.red("Unable to retrieve sha512 from API response:")} ${pc.blue(url.toString())}`);
        return undefined;
    }

    if (oldIntegrity) {
        // First the sha512, because a response without a shasum can still contradict it
        if (!isSameSha512(oldIntegrity, integrity)) {
            throw new IntegrityMismatchError(url, "sha512");
        }
        const shasum: unknown = body.dist.shasum;
        if (typeof shasum !== "string" || !shasum) {
            logger.warn(`${pc.red("Unable to verify the sha1 of the lock file. The API response holds no shasum:")} ${pc.blue(url.toString())}`);
            return undefined;
        }
        if (!isSameSha1(oldIntegrity, shasum)) {
            throw new IntegrityMismatchError(url, "sha1");
        }
        if (hasUnverifiableHash(oldIntegrity)) {
            logger.warn(`${pc.red("Unable to verify the sha384 or sha256 of the lock file. The API response holds only sha1 and sha512:")} ${pc.blue(url.toString())}`);
            return undefined;
        }
    }
    return integrity;
};

const parsePackageName = (key: string): string => {
    const index: number = key.lastIndexOf(MODE_MODULES_PREFIX);
    return index >= 0 ? key.substring(index + MODE_MODULES_PREFIX.length) : key;
};

/**
 * Finds the registry name and version of a lock file entry. For an aliased package, the key holds the alias and not the registry name:
 * - The "packages" section (v2/v3) holds the registry name in "name"
 * - The "dependencies" section (v1/v2) holds both in "version", e.g. "npm:string-width@4.2.3"
 *
 * @param key       key of the lock file entry
 * @param node      lock file entry
 */
const parsePackage = (key: string, node: { name?: string, version: string }): { packageName: string, packageVersion: string } => {
    if (node.version.startsWith(ALIAS_PREFIX)) {
        const spec: string = node.version.substring(ALIAS_PREFIX.length);
        const separatorIndex: number = spec.lastIndexOf("@");
        return { packageName: spec.substring(0, separatorIndex), packageVersion: spec.substring(separatorIndex + 1) };
    }
    return { packageName: node.name || parsePackageName(key), packageVersion: node.version };
};

export const parseRegistryWithPath = (url: URL, packageName: string): URL => {
    const registryUrl: URL = new URL(url.href);
    const index = registryUrl.pathname.indexOf(`/${packageName}/`);
    if (index === -1) {
        throw new Error(`Package name "${packageName}" not found in registry URL: ${url.origin}${url.pathname}`);
    }
    registryUrl.pathname = registryUrl.pathname.substring(0, index + 1);
    return registryUrl;
};

/**
 * Finds the sha1 entries of a lock file. Entries can share a sha1 and use different registries, so each sha1 holds all its candidates
 *
 * @param lockFile      parsed lock file
 */
const collectCandidates = (lockFile: unknown): Map<string, Map<string, Candidate>> => {
    const candidatesBySha1: Map<string, Map<string, Candidate>> = new Map<string, Map<string, Candidate>>();
    const insecureHosts: Set<string> = new Set<string>();
    traverse(lockFile).forEach(function(node) {
        // A workspace link entry holds a relative path in "resolved" and holds no integrity.
        // Therefore the tool parses the URL only for an entry that needs a fix
        if (!node?.resolved || !node.version || !node.integrity?.startsWith(SHA1_PREFIX)) {
            return;
        }
        let resolvedUrl: URL;
        try {
            resolvedUrl = new URL(node.resolved);
        }
        catch (e) {
            logger.warn(`${pc.red("Resolved URL of")} ${pc.blue(this.key)} is not a valid URL`);
            return;
        }
        if (!isRegistrySupported(resolvedUrl)) {
            return;
        }

        const { packageName, packageVersion } = parsePackage(this.key, node);
        const registry: URL = upgradeToHttps(parseRegistryWithPath(resolvedUrl, packageName));
        if (registry.protocol === "http:" && !insecureHosts.has(registry.host)) {
            insecureHosts.add(registry.host);
            logger.warn(`${pc.red("Fetching integrity over insecure HTTP from registry:")} ${pc.blue(registry.host)}`);
        }

        const candidates: Map<string, Candidate> = candidatesBySha1.get(node.integrity) ?? new Map<string, Candidate>();
        candidates.set(formHashApiUrl(registry, packageName, packageVersion).href, { registry, packageName, packageVersion });
        candidatesBySha1.set(node.integrity, candidates);
    });
    return candidatesBySha1;
};

/**
 * Asks all the candidates of a sha1, and returns the integrity from the first registry that verifies the sha1.
 * A mismatch can mean a tampered package. Therefore it is an error, even when another registry verifies the sha1.
 * When the registries return different sha512 values, the tool cannot know which one is correct, and returns no integrity
 *
 * @param oldIntegrity      sha1 integrity from the lock file
 * @param candidates        candidates for the sha1
 */
const findVerifiedIntegrity = async (oldIntegrity: string, candidates: Iterable<Candidate>): Promise<{ newIntegrity?: string, isMismatch: boolean }> => {
    let newIntegrity: string | undefined;
    let isMismatch: boolean = false;
    let isConflict: boolean = false;
    for (const { registry, packageName, packageVersion } of candidates) {
        try {
            const integrity: string | undefined = await getIntegrity(registry, packageName, packageVersion, oldIntegrity);
            if (newIntegrity && integrity && newIntegrity !== integrity) {
                isConflict = true;
                logger.error(`${pc.red("The registries hold different sha512 values for the same sha1:")} ${pc.blue(`${packageName}@${packageVersion}`)}`);
            }
            newIntegrity ??= integrity;
        }
        catch (error) {
            if (!(error instanceof IntegrityMismatchError)) {
                throw error;
            }
            isMismatch = true;
            logger.error(pc.red(error.message));
        }
    }
    return isConflict ? { isMismatch: true } : { newIntegrity, isMismatch };
};

export const fixLockFile = async (lockFileLocation: string): Promise<FixLockFileResult> => {
    const integrityPairsMap: Record<string, string> = {};
    let dirtyCount: number = 0;
    let skippedCount: number = 0;
    let hasMismatch: boolean = false;

    // Read lock file
    let jsonString: string;
    try {
        jsonString = await fs.promises.readFile(lockFileLocation, "utf8");
    }
    catch (e) {
        logger.verbose(`${pc.red("Lock file")} ${pc.blue(lockFileLocation)} ${pc.red("does not exist")}`);
        return FixLockFileResult.FILE_NOT_FOUND_ERROR;
    }

    if (typeof jsonString !== "string" || jsonString.length === 0) {
        logger.warn(`${pc.blue(lockFileLocation)} ${pc.red("is empty")}`);
        return FixLockFileResult.FILE_PARSE_ERROR;
    }

    // Identify indentation and EOL
    const jsonStyleOptions: prettier.Options = detectJsonStyle(jsonString);

    // Parse lock file
    let lockFile;
    try {
        lockFile = JSON.parse(jsonString);
    }
    catch (e) {
        logger.warn(pc.red("Cannot parse JSON"));
        return FixLockFileResult.FILE_PARSE_ERROR;
    }

    // Collect
    const limit = pLimit(MAX_CONCURRENT_PROMISES);
    const candidatesBySha1: Map<string, Map<string, Candidate>> = collectCandidates(lockFile);
    await Promise.all([...candidatesBySha1].map(([oldIntegrity, candidates]) => limit(async () => {
        const { newIntegrity, isMismatch } = await findVerifiedIntegrity(oldIntegrity, candidates.values());
        if (newIntegrity) {
            integrityPairsMap[oldIntegrity] = newIntegrity;
        }
        hasMismatch ||= isMismatch;
    })));

    // Replace
    traverse(lockFile).forEach(function(node) {
        if (node && node.version && node.integrity && integrityPairsMap[node.integrity]) {
            node.integrity = integrityPairsMap[node.integrity];
            ++dirtyCount;
        }
        else if (node && node.version && candidatesBySha1.has(node.integrity)) {
            ++skippedCount;
        }
    });

    if (dirtyCount) {
        try {
            const lockFileString: string = await prettier.format(JSON.stringify(lockFile, null, 2), { ...prettierInitialConfig, ...jsonStyleOptions });
            await fs.promises.writeFile(lockFileLocation, lockFileString, "utf8");
        }
        catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            logger.error(`${pc.red("Unable to write lock file")} ${pc.blue(lockFileLocation)}: ${pc.red(message)}`);
            return FixLockFileResult.FILE_WRITE_ERROR;
        }
        logger.info(`${pc.green("Overwriting lock file")} ${pc.blue(lockFileLocation)} with ${pc.red(dirtyCount)} integrity ${dirtyCount > 1 ? "fixes" : "fix"}`);
    }
    else if (!skippedCount) {
        logger.info(`${pc.green("No change needed for lock file")} ${pc.blue(lockFileLocation)}`);
    }

    if (skippedCount) {
        const message: string = `${pc.red(`Skipped ${skippedCount} ${skippedCount > 1 ? "entries" : "entry"} with an unverified sha1 in lock file`)} ${pc.blue(lockFileLocation)}`;
        if (hasMismatch) {
            logger.error(message);
        }
        else {
            logger.warn(message);
        }
    }
    if (hasMismatch) {
        return FixLockFileResult.INTEGRITY_MISMATCH_ERROR;
    }
    return dirtyCount ? FixLockFileResult.FILE_FIXED : FixLockFileResult.FILE_NOT_CHANGED;
};
