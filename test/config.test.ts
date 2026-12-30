import type { FixLockFileIntegrityConfig } from "../src";
import { defaultFixLockFileIntegrityConfig, defaultPrettierOptions, getConfig, setVerbose } from "../src";
import fs from "fs";
import os from "os";
import path from "path";

describe("Test config", () => {
    beforeEach(() => {
        jest.spyOn(console, "info").mockImplementation(() => {});
        jest.spyOn(console, "error").mockImplementation(() => {});
        jest.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("Should get default config", async () => {
        const defaultConfig: FixLockFileIntegrityConfig = await getConfig();

        expect(defaultConfig).toEqual({ ...defaultFixLockFileIntegrityConfig, prettier: defaultPrettierOptions });
    });
    
    it("Should merge config from TypeScript file into default config", async () => {
        const defaultConfig: FixLockFileIntegrityConfig = await getConfig(path.resolve(__dirname, "resources", "fix-lockfile.config.ts"));

        expect(defaultConfig).toEqual({
            includePaths: [
                "./",
                "./packages/a",
                "./packages/b"
            ],
            includeWorkspaces: true,
            lockFileNames: [
                "package-lock.json"
            ],
            prettier: {
                endOfLine: "cr",
                parser: "json",
                tabWidth: 2,
                useTabs: true
            }
        });
    });

    it("Should merge config from JavaScript file into default config", async () => {
        const defaultConfig: FixLockFileIntegrityConfig = await getConfig(path.resolve(__dirname, "resources", ".fix-lockfile.js"));

        expect(defaultConfig).toEqual({
            includePaths: [
                "./",
                "./packages/a",
                "./packages/b"
            ],
            includeWorkspaces: true,
            lockFileNames: [
                "package-lock.json"
            ],
            prettier: {
                endOfLine: "cr",
                parser: "json",
                tabWidth: 2,
                useTabs: true
            }
        });
    });

    it("Should merge config from JSON file into default config", async () => {
        const defaultConfig: FixLockFileIntegrityConfig = await getConfig(path.resolve(__dirname, "resources", ".fix-lockfile.json"));

        expect(defaultConfig).toEqual({
            includePaths: [
                "./",
                "./packages/a",
                "./packages/b"
            ],
            includeWorkspaces: true,
            lockFileNames: [
                "package-lock.json"
            ],
            prettier: {
                endOfLine: "cr",
                parser: "json",
                tabWidth: 2,
                useTabs: true
            }
        });
    });

    it("Should parse registries correctly and warn on invalid URL in config", async () => {
        setVerbose(true);

        const defaultConfig: FixLockFileIntegrityConfig = await getConfig(path.resolve(__dirname, "resources", ".fix-lockfile-invalid-url.json"));

        expect(defaultConfig).toEqual({
            includePaths: [
                "./",
                "./packages/a",
                "./packages/b"
            ],
            includeWorkspaces: true,
            lockFileNames: [
                "package-lock.json"
            ],
            registries: [
                new URL("https://www.goodurl.com")
            ],
            prettier: {
                endOfLine: "cr",
                parser: "json",
                tabWidth: 2,
                useTabs: true
            }
        });
        expect(console.warn).toHaveBeenCalledTimes(1);
        expect(console.warn).toHaveBeenCalledWith("Invalid registry URL in configuration: invalid[::]Url");
    });

    it.each([
        ["URL", "https://user:secret@registry.company.com", "https://***@registry.company.com"],
        ["URL without a password", "https://secret@registry.company.com", "https://***@registry.company.com"],
        ["hostname", "user:secret@registry.company.com", "***@registry.company.com"],
        ["invalid URL", "https://user:sec/ret@invalid[::]Url", "https://***@invalid[::]Url"]
    ])("Should not log the credentials of a registry - %s", async (_description, registry, expectedText) => {
        const dir: string = fs.mkdtempSync(path.join(os.tmpdir(), "fix-lockfile-config-"));
        const configPath: string = path.join(dir, ".fix-lockfile.json");
        fs.writeFileSync(configPath, JSON.stringify({ registries: [registry] }));
        setVerbose(true);

        try {
            await getConfig(configPath);
        }
        finally {
            setVerbose(false);
            fs.rmSync(dir, { recursive: true, force: true });
        }

        const loggedText: string = [console.info, console.warn].flatMap((log) => jest.mocked(log).mock.calls.flat()).join("\n");
        expect(loggedText).toContain(expectedText);
        expect(loggedText).not.toMatch(/secret|sec\/ret/);
    });
});
