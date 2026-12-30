import fs from "fs";
import { fixLockFile, FixLockFileResult, formHashApiUrl, getIntegrity, logger, parseRegistryWithPath } from "../src";
import { setRegistriesConfiguration } from "../src/registries";

const fsPromises = fs.promises;

const SHA512: string = "sha512-longHash";
const SHA1: string = "sha1-shortHash";
const SHASUM: string = Buffer.from("shortHash", "base64").toString("hex"); // the registry holds the same SHA1 in hex

const LOCKFILE_V1_SIMPLE_PACKAGE = {
    packageName: {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1,
        engines: {
            node: "^14.15.0 || >=16.0.0"
        },
        os: [
            "darwin"
        ]
    }
};

const LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE = {
    i: {
        version: "1.0.0",
        resolved: "https://registry.company.com/private/subpath/i/-/i-1.0.0.tgz",
        integrity: SHA1
    }
};

const LOCKFILE_V1_SCOPED_PACKAGE = {
    "@scopeName/packageName": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/@scopeName/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};

const LOCKFILE_V2_SIMPLE_PACKAGE = {
    "node_modules/packageName": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};
const LOCKFILE_V2_SCOPED_PACKAGE = {
    "node_modules/@scopeName/packageName": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/@scopeName/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};

// npm records a workspace package as a link. "resolved" holds a relative path and there is no integrity
const LOCKFILE_V2_WORKSPACE_LINK = {
    "node_modules/@scopeName/a": {
        resolved: "packages/a",
        link: true
    },
    "node_modules/packageName": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};

// npm v1 format (also the "dependencies" section of v2) records an alias in "version", and holds no "name"
const LOCKFILE_V1_ALIAS_PACKAGE = {
    aliasName: {
        version: "npm:packageName@1.0.0",
        resolved: "https://registry.npmjs.org/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};
const LOCKFILE_V1_SCOPED_ALIAS_PACKAGE = {
    aliasName: {
        version: "npm:@scopeName/packageName@1.0.0",
        resolved: "https://registry.npmjs.org/@scopeName/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};

// npm v2/v3 "packages" section records the registry package of an alias in "name"
const LOCKFILE_V2_ALIAS_PACKAGE = {
    "node_modules/aliasName": {
        name: "packageName",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};
const LOCKFILE_V2_SCOPED_ALIAS_PACKAGE = {
    "node_modules/aliasName": {
        name: "@scopeName/packageName",
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/@scopeName/packageName/-/packageName-1.0.0.tgz",
        integrity: SHA1
    }
};

describe("Test fix lockfile integrity", () => {
    describe("Test registry parsing from resolved field", () => {
        it("Test simple package name", () => {
            let registryPathUrl = parseRegistryWithPath(new URL(LOCKFILE_V1_SIMPLE_PACKAGE.packageName.resolved), "packageName");
            expect(registryPathUrl.toString()).toEqual("https://registry.npmjs.org/");
        });

        it("Test short package name", () => {
            let registryPathUrl = parseRegistryWithPath(new URL(LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE.i.resolved), "i");
            expect(registryPathUrl.toString()).toEqual("https://registry.company.com/private/subpath/");
        });

        it("Should throw when package name is not found in resolved URL", () => {
            expect(() => parseRegistryWithPath(
                new URL("https://registry.npmjs.org/otherPackage/-/otherPackage-1.0.0.tgz"),
                "missingPackage"
            )).toThrow("Package name \"missingPackage\" not found in registry URL");
        });
    });

    describe("Test API URL forming", () => {
        it("Test private NPM registry package", () => {
            let packageName = Object.keys(LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE)[0];
            let registryPathUrl: URL = parseRegistryWithPath(new URL(LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE[packageName].resolved), packageName);
            let apiUrl = formHashApiUrl(registryPathUrl, packageName, LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE[packageName].version);
            expect(apiUrl.toString()).toEqual("https://registry.company.com/private/subpath/i/1.0.0");
        });

        it("Test scoped package", () => {
            let packageName = Object.keys(LOCKFILE_V1_SCOPED_PACKAGE)[0];
            let registryPathUrl: URL = parseRegistryWithPath(new URL(LOCKFILE_V1_SCOPED_PACKAGE[packageName].resolved), packageName);
            let apiUrl = formHashApiUrl(registryPathUrl, packageName, LOCKFILE_V1_SCOPED_PACKAGE[packageName].version);
            expect(apiUrl.toString()).toEqual("https://registry.npmjs.org/@scopeName/packageName/1.0.0");
        });
    });

    describe("Test error handling hitting hash API", () => {
        const packageName = Object.keys(LOCKFILE_V1_SIMPLE_PACKAGE)[0];
        const registry: URL = parseRegistryWithPath(new URL(LOCKFILE_V1_SIMPLE_PACKAGE[packageName].resolved), packageName);
        const packageVersion = LOCKFILE_V1_SIMPLE_PACKAGE[packageName].version;

        it("should log warning when error retrieving response from API", async () => {
            const mockedError = new Error("Error message");
            jest.spyOn(global, "fetch").mockRejectedValue(mockedError);
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result = await getIntegrity(registry, packageName, packageVersion);

            expect(result).toBeUndefined();
            expect(logger.warn).toHaveBeenCalledTimes(1);
        });

        it("should log warning when unable to retrieve sha512 from API response", async () => {
            jest.spyOn(global, "fetch").mockResolvedValue({
                status: 200,
                json: jest.fn().mockResolvedValue({ dist: { integrity: "sha1-abc" } })
            } as unknown as Response);
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result = await getIntegrity(registry, packageName, packageVersion);

            expect(result).toBeUndefined();
            expect(logger.warn).toHaveBeenCalledTimes(1);
        });

        it("should return undefined and log warning when API returns 404", async () => {
            jest.spyOn(global, "fetch").mockResolvedValue({
                status: 404,
                json: jest.fn().mockResolvedValue({})
            } as unknown as Response);
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result = await getIntegrity(registry, packageName, packageVersion);

            expect(result).toBeUndefined();
            expect(logger.warn).toHaveBeenCalledTimes(1);
        });

        it("should return undefined and log warning when API response JSON cannot be parsed", async () => {
            jest.spyOn(global, "fetch").mockResolvedValue({
                status: 200,
                json: jest.fn().mockRejectedValue(new Error("JSON parse error"))
            } as unknown as Response);
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result = await getIntegrity(registry, packageName, packageVersion);

            expect(result).toBeUndefined();
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Unable to parse JSON"));
        });
    });

    describe("Test fixLockFile", () => {
        beforeEach(() => {
            jest.spyOn(global, "fetch").mockResolvedValue({
                status: 200,
                json: jest.fn().mockResolvedValue({ dist: { integrity: SHA512, shasum: SHASUM } })
            } as unknown as Response);

            jest.spyOn(console, "info").mockImplementation(() => {});
            jest.spyOn(console, "error").mockImplementation(() => {});
            jest.spyOn(console, "warn").mockImplementation(() => {});
        });

        afterEach(() => {
            jest.restoreAllMocks();
        });

        it("Test fixLockFile - file not found", async () => {
            jest.spyOn(fsPromises, "readFile").mockImplementation(() => {
                throw new Error("File not found");
            });

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_FOUND_ERROR);
        });

        it("Test fixLockFile - empty file - file parse error", async () => {
            jest.spyOn(fsPromises, "readFile").mockResolvedValue("");

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_PARSE_ERROR);
        });

        it("Test fixLockFile - corrupt json - file parse error", async () => {
            jest.spyOn(fsPromises, "readFile").mockResolvedValue("{ AAA }");

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_PARSE_ERROR);
        });

        it("Test fixLockFile - file write error", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V1_SIMPLE_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {
                throw new Error("File write error");
            });

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_WRITE_ERROR);
        });

        it("Should handle lock file version 1 - simple package", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V1_SIMPLE_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it("Should not warn about a workspace link entry", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V2_WORKSPACE_LINK, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(logger.warn).not.toHaveBeenCalled();
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(SHA1, SHA512), "utf8");
        });

        it("Should handle lock file version 1 - scoped package", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V1_SCOPED_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it("Should handle lock file version 2 - simple package", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V2_SIMPLE_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it("Should handle lock file version 2 - scoped package", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V2_SCOPED_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it.each([
            ["version 1 - alias", LOCKFILE_V1_ALIAS_PACKAGE, "https://registry.npmjs.org/packageName/1.0.0"],
            ["version 1 - scoped alias", LOCKFILE_V1_SCOPED_ALIAS_PACKAGE, "https://registry.npmjs.org/@scopeName/packageName/1.0.0"],
            ["version 2 - alias", LOCKFILE_V2_ALIAS_PACKAGE, "https://registry.npmjs.org/packageName/1.0.0"],
            ["version 2 - scoped alias", LOCKFILE_V2_SCOPED_ALIAS_PACKAGE, "https://registry.npmjs.org/@scopeName/packageName/1.0.0"]
        ])("Should handle lock file %s", async (_description, lockFile, expectedUrl) => {
            const jsonString = JSON.stringify(lockFile, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith(new URL(expectedUrl), expect.anything());
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it.each([
            ["name", "//evil.example", { "node_modules/aliasName": { name: "//evil.example", version: "1.0.0" } }],
            ["name with a scheme", "https://evil.example", { "node_modules/aliasName": { name: "https://evil.example", version: "1.0.0" } }],
            ["alias version", "//evil.example", { aliasName: { version: "npm://evil.example@1.0.0" } }],
            ["key", "//evil.example", { "//evil.example": { version: "1.0.0" } }]
        ])("Should not send a request to another host - crafted %s", async (_description, craftedName, lockFile) => {
            const [key, entry] = Object.entries(lockFile)[0];
            const resolved: string = `https://registry.npmjs.org/${craftedName}/-/x-1.0.0.tgz`;
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify({ [key]: { ...entry, resolved, integrity: SHA1 } }));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            await fixLockFile("fileLocation");

            const requestedHosts = jest.mocked(global.fetch).mock.calls.map(([url]) => (url as URL).host);
            expect(requestedHosts).toEqual(["registry.npmjs.org"]);
        });

        it("Should not fix an entry when its SHA1 does not match the registry", async () => {
            jest.mocked(global.fetch).mockResolvedValue({
                status: 200,
                json: jest.fn().mockResolvedValue({ dist: { integrity: SHA512, shasum: "0".repeat(40) } })
            } as unknown as Response);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(LOCKFILE_V2_SIMPLE_PACKAGE));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            jest.spyOn(logger, "error").mockImplementation(() => {});
            jest.spyOn(logger, "info").mockImplementation(() => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.INTEGRITY_MISMATCH_ERROR);
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
            expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("does not match"));
            expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Skipped 1 entry"));
            expect(logger.info).not.toHaveBeenCalled();
        });

        it("Should fix the other entries when one SHA1 does not match the registry", async () => {
            const badSha1: string = "sha1-otherHash";
            const lockFile = {
                ...LOCKFILE_V2_SIMPLE_PACKAGE,
                "node_modules/other": { version: "1.0.0", resolved: "https://registry.npmjs.org/other/-/other-1.0.0.tgz", integrity: badSha1 }
            };
            const jsonString = JSON.stringify(lockFile, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.INTEGRITY_MISMATCH_ERROR);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(SHA1, SHA512), "utf8");
        });

        it.each([
            ["first registry returns no SHA1", undefined, false, FixLockFileResult.FILE_FIXED],
            ["first registry returns another SHA1", "0".repeat(40), false, FixLockFileResult.INTEGRITY_MISMATCH_ERROR],
            ["last registry returns another SHA1", "0".repeat(40), true, FixLockFileResult.INTEGRITY_MISMATCH_ERROR]
        ])("Should ask all the registries of the same SHA1 - %s", async (_description, shasum, isMirrorLast, expectedResult) => {
            const entry = (host: string) => ({ version: "1.0.0", resolved: `https://${host}/packageName/-/packageName-1.0.0.tgz`, integrity: SHA1 });
            const hosts: Array<string> = ["mirror.company.com", "registry.npmjs.org"];
            if (isMirrorLast) {
                hosts.reverse();
            }
            const lockFile = { "node_modules/packageName": entry(hosts[0]), "node_modules/a/node_modules/packageName": entry(hosts[1]) };
            const jsonString = JSON.stringify(lockFile, null, 2) + "\n";
            jest.mocked(global.fetch).mockImplementation(async (url) => ({
                status: 200,
                json: async () => ({ dist: { integrity: SHA512, shasum: (url as URL).host === "mirror.company.com" ? shasum : SHASUM } })
            }) as unknown as Response);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            setRegistriesConfiguration(false, [new URL("https://mirror.company.com")]);

            let result: FixLockFileResult;
            try {
                result = await fixLockFile("fileLocation");
            }
            finally {
                setRegistriesConfiguration(false);
            }

            expect(result).toEqual(expectedResult);
            expect(console.error).toHaveBeenCalledTimes(expectedResult === FixLockFileResult.FILE_FIXED ? 0 : 1);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(new RegExp(SHA1, "g"), SHA512), "utf8");
        });

        it.each([
            ["no SHA1", undefined],
            ["an empty SHA1", ""],
            ["a SHA1 that is not a string", 123]
        ])("Should not fix an entry when the registry returns %s", async (_description, shasum) => {
            jest.mocked(global.fetch).mockResolvedValue({
                status: 200,
                json: jest.fn().mockResolvedValue({ dist: { integrity: SHA512, shasum } })
            } as unknown as Response);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(LOCKFILE_V2_SIMPLE_PACKAGE));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Unable to verify"));
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Skipped 1 entry"));
            expect(console.info).not.toHaveBeenCalled();
        });

        it("Should request the hash over HTTPS when npmjs is resolved over HTTP", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V2_SIMPLE_PACKAGE, null, 2).replace("https://", "http://") + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            jest.spyOn(logger, "warn").mockImplementation(() => {});

            await fixLockFile("fileLocation");

            expect(global.fetch).toHaveBeenCalledWith(new URL("https://registry.npmjs.org/packageName/1.0.0"), expect.anything());
            expect(logger.warn).not.toHaveBeenCalled();
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(SHA1, SHA512), "utf8");
        });

        it("Should keep HTTP for another registry and warn once", async () => {
            const entry = (name: string, integrity: string) => ({ version: "1.0.0", resolved: `http://registry.company.com/${name}/-/${name}-1.0.0.tgz`, integrity });
            const lockFile = { "node_modules/a": entry("a", SHA1), "node_modules/b": entry("b", "sha1-otherHash") };
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            jest.spyOn(logger, "warn").mockImplementation(() => {});
            setRegistriesConfiguration(false, [new URL("http://registry.company.com")]);

            try {
                await fixLockFile("fileLocation");
            }
            finally {
                setRegistriesConfiguration(false);
            }

            expect(global.fetch).toHaveBeenCalledWith(new URL("http://registry.company.com/a/1.0.0"), expect.anything());
            expect(global.fetch).toHaveBeenCalledWith(new URL("http://registry.company.com/b/1.0.0"), expect.anything());
            const httpWarnings = jest.mocked(logger.warn).mock.calls.filter(([message]) => String(message).includes("insecure HTTP"));
            expect(httpWarnings).toHaveLength(1);
        });

        it.each([
            ["path", "../evil/1.0.0", "..%2Fevil%2F1.0.0"],
            ["alias path", "npm:packageName@../evil/1.0.0", "..%2Fevil%2F1.0.0"],
            ["query", "1.0.0?a=b", "1.0.0%3Fa%3Db"],
            ["fragment", "1.0.0#a", "1.0.0%23a"]
        ])("Should not look up another package - crafted version with a %s", async (_description, version, expectedVersion) => {
            const lockFile = { packageName: { ...LOCKFILE_V1_SIMPLE_PACKAGE.packageName, version } };
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            await fixLockFile("fileLocation");

            expect(jest.mocked(global.fetch).mock.calls.map(([url]) => String(url))).toEqual([`https://registry.npmjs.org/packageName/${expectedVersion}`]);
        });

        it("Should not send a request to a registry that is not in the configuration", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V1_PRIV_REG_SIMPLE_NAME_PACKAGE);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
            expect(global.fetch).not.toHaveBeenCalled();
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
        });

        it("Should not report an unexpected error as a mismatch", async () => {
            const unexpectedError = new Error("Unexpected error");
            jest.mocked(global.fetch).mockResolvedValue({
                get status() {
                    throw unexpectedError;
                }
            } as unknown as Response);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(LOCKFILE_V2_SIMPLE_PACKAGE));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            await expect(fixLockFile("fileLocation")).rejects.toBe(unexpectedError);

            expect(fsPromises.writeFile).not.toHaveBeenCalled();
        });

        describe("Credentials in the resolved URL", () => {
            const lockFileWith = (resolved: string) => JSON.stringify({ "node_modules/packageName": { version: "1.0.0", resolved, integrity: SHA1 } }, null, 2) + "\n";
            const loggedText = (): string => [console.info, console.warn, console.error].flatMap((log) => jest.mocked(log).mock.calls.flat()).join("\n");

            beforeEach(() => {
                jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            });

            afterEach(() => {
                setRegistriesConfiguration(false);
            });

            it.each([
                ["plain", "user:secret", "user:secret"],
                ["encoded", "user%40company:se%3Acret", "user@company:se:cret"],
                ["with an invalid encoding", "user:secret%", "user:secret%"]
            ])("Should send credentials in a header over HTTPS - %s", async (_description, credentials, expectedCredentials) => {
                const jsonString = lockFileWith(`https://${credentials}@registry.npmjs.org/packageName/-/packageName-1.0.0.tgz`);
                jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);

                const result: FixLockFileResult = await fixLockFile("fileLocation");

                expect(result).toEqual(FixLockFileResult.FILE_FIXED);
                const [url, options] = jest.mocked(global.fetch).mock.calls[0];
                expect(String(url)).toEqual("https://registry.npmjs.org/packageName/1.0.0");
                expect(options.headers).toHaveProperty("Authorization", `Basic ${Buffer.from(expectedCredentials).toString("base64")}`);
                expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(SHA1, SHA512), "utf8");
            });

            it("Should not send credentials over HTTP", async () => {
                setRegistriesConfiguration(true);
                jest.spyOn(fsPromises, "readFile").mockResolvedValue(lockFileWith("http://user:secret@registry.company.com/packageName/-/packageName-1.0.0.tgz"));

                await fixLockFile("fileLocation");

                const [url, options] = jest.mocked(global.fetch).mock.calls[0];
                expect(String(url)).toEqual("http://registry.company.com/packageName/1.0.0");
                expect(options.headers).not.toHaveProperty("Authorization");
                expect(loggedText()).not.toContain("secret");
            });

            it.each([
                ["a failed response", { status: 401 }],
                ["a mismatch", { status: 200, json: async () => ({ dist: { integrity: SHA512, shasum: "0".repeat(40) } }) }],
                ["a missing SHA1", { status: 200, json: async () => ({ dist: { integrity: SHA512 } }) }]
            ])("Should not log credentials on %s", async (_description, response) => {
                jest.mocked(global.fetch).mockResolvedValue(response as unknown as Response);
                jest.spyOn(fsPromises, "readFile").mockResolvedValue(lockFileWith("https://user:secret@registry.npmjs.org/packageName/-/packageName-1.0.0.tgz"));

                await fixLockFile("fileLocation");

                expect(loggedText()).toContain("https://registry.npmjs.org/packageName/1.0.0");
                expect(loggedText()).not.toContain("secret");
            });

            it("Should not log credentials of an invalid URL", async () => {
                jest.spyOn(fsPromises, "readFile").mockResolvedValue(lockFileWith("//user:secret@registry.npmjs.org/packageName/-/packageName-1.0.0.tgz"));

                await fixLockFile("fileLocation");

                expect(loggedText()).toContain("node_modules/packageName");
                expect(loggedText()).not.toContain("secret");
            });

            it("Should not expose credentials when the package name is not in the URL", () => {
                const url = new URL("https://user:secret@registry.npmjs.org/other/-/other-1.0.0.tgz?token=secret");

                expect(() => parseRegistryWithPath(url, "packageName")).toThrow(/registry URL: https:\/\/registry\.npmjs\.org\/other\/-\/other-1\.0\.0\.tgz$/);
            });
        });

        it.each([
            ["the same SHA512", `${SHA1} ${SHA512}`, FixLockFileResult.FILE_FIXED],
            ["the same SHA512 with an option", `${SHA1}?a ${SHA512}?b`, FixLockFileResult.FILE_FIXED],
            ["one matching SHA512 of two", `${SHA1} sha512-otherHash ${SHA512}`, FixLockFileResult.FILE_FIXED],
            ["another SHA512", `${SHA1} sha512-otherHash`, FixLockFileResult.INTEGRITY_MISMATCH_ERROR]
        ])("Should compare the SHA512 of an entry that also holds a SHA1 - %s", async (_description, integrity, expectedResult) => {
            const jsonString = JSON.stringify({ "node_modules/packageName": { ...LOCKFILE_V2_SIMPLE_PACKAGE["node_modules/packageName"], integrity } }, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(expectedResult);
            if (expectedResult === FixLockFileResult.FILE_FIXED) {
                expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", jsonString.replace(integrity, SHA512), "utf8");
            }
            else {
                expect(fsPromises.writeFile).not.toHaveBeenCalled();
                expect(console.error).toHaveBeenCalledWith(expect.stringContaining("The sha512 of the lock file does not match"));
            }
        });

        it("Should report another SHA512 when the registry returns no SHA1", async () => {
            jest.mocked(global.fetch).mockResolvedValue({ status: 200, json: async () => ({ dist: { integrity: SHA512 } }) } as unknown as Response);
            const lockFile = { packageName: { ...LOCKFILE_V1_SIMPLE_PACKAGE.packageName, integrity: `${SHA1} sha512-otherHash` } };
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.INTEGRITY_MISMATCH_ERROR);
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
        });

        it.each([
            ["two SHA512 values", `${SHA512} sha512-otherHash`],
            ["a SHA512 with an option", `${SHA512}?a`],
            ["an empty SHA512", "sha512-"],
            ["a value that is not a string", 123]
        ])("Should not write a registry integrity that is not one SHA512 - %s", async (_description, integrity) => {
            jest.mocked(global.fetch).mockResolvedValue({ status: 200, json: async () => ({ dist: { integrity, shasum: SHASUM } }) } as unknown as Response);
            const lockFile = { packageName: { ...LOCKFILE_V1_SIMPLE_PACKAGE.packageName, integrity: `${SHA1} ${SHA512}` } };
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
            expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Unable to retrieve sha512"));
        });

        it("Should not fix an entry when two registries return different SHA512 values", async () => {
            const entry = (host: string) => ({ version: "1.0.0", resolved: `https://${host}/packageName/-/packageName-1.0.0.tgz`, integrity: SHA1 });
            const lockFile = { "node_modules/packageName": entry("mirror.company.com"), "node_modules/a/node_modules/packageName": entry("registry.npmjs.org") };
            jest.mocked(global.fetch).mockImplementation(async (url) => ({
                status: 200,
                json: async () => ({ dist: { integrity: (url as URL).host === "mirror.company.com" ? "sha512-otherHash" : SHA512, shasum: SHASUM } })
            }) as unknown as Response);
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            setRegistriesConfiguration(false, [new URL("https://mirror.company.com")]);

            let result: FixLockFileResult;
            try {
                result = await fixLockFile("fileLocation");
            }
            finally {
                setRegistriesConfiguration(false);
            }

            expect(result).toEqual(FixLockFileResult.INTEGRITY_MISMATCH_ERROR);
            expect(fsPromises.writeFile).not.toHaveBeenCalled();
            expect(console.error).toHaveBeenCalledWith(expect.stringContaining("different sha512"));
        });

        it.each([
            ["a SHA384", `${SHA1} sha384-otherHash`, FixLockFileResult.FILE_NOT_CHANGED],
            ["a SHA256", `${SHA1} sha256-otherHash`, FixLockFileResult.FILE_NOT_CHANGED],
            ["a SHA384 and the same SHA512", `${SHA1} sha384-otherHash ${SHA512}`, FixLockFileResult.FILE_FIXED]
        ])("Should keep a strong hash that the registry cannot verify - %s", async (_description, integrity, expectedResult) => {
            const lockFile = { packageName: { ...LOCKFILE_V1_SIMPLE_PACKAGE.packageName, integrity } };
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(JSON.stringify(lockFile));
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            const isFixed: boolean = expectedResult === FixLockFileResult.FILE_FIXED;
            expect(result).toEqual(expectedResult);
            expect(fsPromises.writeFile).toHaveBeenCalledTimes(isFixed ? 1 : 0);
            expect(console.warn).toHaveBeenCalledTimes(isFixed ? 0 : 2);
        });

        it("Should skip null values in the lock file", async () => {
            const lockFile = { packages: { "": { name: "demo", license: null }, ...LOCKFILE_V2_SIMPLE_PACKAGE } };
            const jsonString = JSON.stringify(lockFile, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            const expectedJsonString = jsonString.replace(SHA1, SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });

        it("Should not change lock file when not needed", async () => {
            const jsonString = JSON.stringify(LOCKFILE_V1_SIMPLE_PACKAGE, null, 2).replace(SHA1, SHA512) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
            expect(global.fetch).not.toHaveBeenCalled();
        });

        it("Should warn and skip node with invalid resolved URL", async () => {
            const lockfileWithInvalidUrl = {
                packageName: {
                    version: "1.0.0",
                    resolved: "not-a-url",
                    integrity: SHA1
                }
            };
            const jsonString = JSON.stringify(lockfileWithInvalidUrl, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
            expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("is not a valid URL"));
        });

        it("Should not share cache between calls (cache isolation)", async () => {
            // First call: SHA1 → SHA512
            const jsonString1 = JSON.stringify(LOCKFILE_V1_SIMPLE_PACKAGE, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValueOnce(jsonString1);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});
            await fixLockFile("fileLocation");

            // Second call: already SHA512, no change expected
            const jsonString2 = JSON.stringify(LOCKFILE_V1_SIMPLE_PACKAGE, null, 2).replace(SHA1, SHA512) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValueOnce(jsonString2);
            const result = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_NOT_CHANGED);
        });

        it("Should fetch same package/version only once", async () => {
            const jsonString = JSON.stringify({ ...LOCKFILE_V1_SIMPLE_PACKAGE, ...LOCKFILE_V2_SIMPLE_PACKAGE }, null, 2) + "\n";
            jest.spyOn(fsPromises, "readFile").mockResolvedValue(jsonString);
            jest.spyOn(fsPromises, "writeFile").mockImplementation(async () => {});

            const result: FixLockFileResult = await fixLockFile("fileLocation");

            expect(result).toEqual(FixLockFileResult.FILE_FIXED);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const expectedJsonString = jsonString.replace(new RegExp(SHA1, "g"), SHA512);
            expect(fsPromises.writeFile).toHaveBeenCalledWith("fileLocation", expectedJsonString, "utf8");
        });
    });
});
