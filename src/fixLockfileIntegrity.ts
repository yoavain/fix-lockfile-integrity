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


// Prettier config
const prettierInitialConfig: prettier.Options = {
    parser: "json",
    printWidth: 0 // to always have new lines
};

type NPMJS_METADATA_PARTIAL = { dist: { integrity: string, shasum?: string } };

export const formHashApiUrl = (registry: URL, packageName: string, packageVersion: string) => {
    // The lock file controls the name and the version.
    // The "./" prefix keeps a name such as "//host" or "https://host" from replacing the registry host.
    // The encoding keeps a version such as "../other/1.0.0" from selecting another package
    const integrityUrlPath: string = `./${packageName}/${encodeURIComponent(packageVersion)}`;
    return new URL(integrityUrlPath, registry);
};

/**
 * Checks a sha1 integrity (base64) against the shasum of the registry (hex)
 *
 * @param integrity     integrity from the lock file. It can hold more than one hash, separated by whitespace
 * @param shasum        shasum from the registry
 */
const isSameSha1 = (integrity: string, shasum: string): boolean => {
    return integrity.split(/\s+/)
        .filter((hash: string) => hash.startsWith(SHA1_PREFIX))
        .some((hash: string) => Buffer.from(hash.substring(SHA1_PREFIX.length), "base64").toString("hex") === shasum.toLowerCase());
};

/**
 * Fetches for sha512 integrity for a package version
 *
 * @param registry          registry
 * @param packageName       package name
 * @param packageVersion    package version
 * @param oldIntegrity      sha1 integrity from the lock file. When given, the registry must hold the same sha1
 */
export const getIntegrity = async (
    registry: URL,
    packageName: string,
    packageVersion: string,
    oldIntegrity?: string
): Promise<string | undefined> => {
    const url: URL = formHashApiUrl(registry, packageName, packageVersion);
    let response: globalThis.Response;
    try {
        response = await fetch(url, { headers: { Accept: "application/json" } });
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

    const integrity: string = body?.dist?.integrity;
    if (!integrity?.startsWith("sha512")) {
        logger.warn(`${pc.red("Unable to retrieve sha512 from API response:")} ${pc.blue(url.toString())}`);
        return undefined;
    }

    if (oldIntegrity) {
        const shasum: unknown = body.dist.shasum;
        if (typeof shasum !== "string" || !shasum) {
            logger.warn(`${pc.red("Skipping. Unable to verify the sha1 of the lock file. The API response holds no shasum:")} ${pc.blue(url.toString())}`);
            return undefined;
        }
        if (!isSameSha1(oldIntegrity, shasum)) {
            logger.warn(`${pc.red("Skipping. The sha1 of the lock file does not match the registry:")} ${pc.blue(url.toString())}`);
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
        throw new Error(`Package name "${packageName}" not found in registry URL: ${url.href}`);
    }
    registryUrl.pathname = registryUrl.pathname.substring(0, index + 1);
    return registryUrl;
};

export const fixLockFile = async (lockFileLocation: string): Promise<FixLockFileResult> => {
    const integrityPairsMap: Record<string, string> = {};
    let dirtyCount: number = 0;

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
    let promises: Array<Promise<void>> = [];
    let hashesFound: Set<string> = new Set<string>();
    const insecureHosts: Set<string> = new Set<string>();
    traverse(lockFile).forEach(function(node) {
        let resolvedUrl: URL;
        // A workspace link entry holds a relative path in "resolved" and holds no integrity.
        // Therefore the tool parses the URL only for an entry that needs a fix
        if (node?.resolved && node.integrity?.startsWith("sha1-")) {
            try {
                resolvedUrl = new URL(node.resolved);
            }
            catch (e) {
                logger.warn(`${pc.red("Resolved URL")} ${pc.blue(node.resolved)} is not a valid URL`);
            }
        }
        if (node && node.version && resolvedUrl && node.integrity?.startsWith("sha1-") && isRegistrySupported(resolvedUrl)) {
            const { packageName, packageVersion } = parsePackage(this.key, node);
            const registry: URL = upgradeToHttps(parseRegistryWithPath(resolvedUrl, packageName));
            if (registry.protocol === "http:" && !insecureHosts.has(registry.host)) {
                insecureHosts.add(registry.host);
                logger.warn(`${pc.red("Fetching integrity over insecure HTTP from registry:")} ${pc.blue(registry.host)}`);
            }
            const oldIntegrity: string = node.integrity;

            if (!hashesFound.has(oldIntegrity)) {
                hashesFound.add(oldIntegrity);
                promises.push(limit(async () => {
                    const newIntegrity = await getIntegrity(registry, packageName, packageVersion, oldIntegrity);
                    if (newIntegrity) {
                        integrityPairsMap[oldIntegrity] = newIntegrity;
                    }
                }));
            }
        }
    });
    await Promise.all(promises);

    // Replace
    traverse(lockFile).forEach(function(node) {
        if (node && node.version && node.integrity && integrityPairsMap[node.integrity]) {
            node.integrity = integrityPairsMap[node.integrity];
            ++dirtyCount;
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
        return FixLockFileResult.FILE_FIXED;
    }
    else {
        logger.info(`${pc.green("No change needed for lock file")} ${pc.blue(lockFileLocation)}`);
        return FixLockFileResult.FILE_NOT_CHANGED;
    }
};
