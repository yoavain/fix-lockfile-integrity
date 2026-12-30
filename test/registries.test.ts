import { isRegistrySupported, NPMJS_REGISTRY_URL, setRegistriesConfiguration, upgradeToHttps } from "../src/registries";

describe("Test upgrade to HTTPS", () => {
    it.each([
        ["http://registry.npmjs.org/", "https://registry.npmjs.org/"],
        ["http://registry.npmjs.org:8080/", "https://registry.npmjs.org/"],
        ["https://registry.npmjs.org/", "https://registry.npmjs.org/"],
        ["http://registry.npmjs.org//evil.example/", "https://registry.npmjs.org//evil.example/"],
        ["http://registry.company.com/npm/", "http://registry.company.com/npm/"]
    ])("Should map %s to %s", (url, expectedUrl) => {
        expect(upgradeToHttps(new URL(url)).toString()).toEqual(expectedUrl);
    });
});

describe("Test upgrade to HTTPS of a configured registry", () => {
    afterEach(() => {
        setRegistriesConfiguration(false);
    });

    it.each([
        ["https://registry.company.com", "http://registry.company.com/npm/", "https://registry.company.com/npm/"],
        ["https://registry.company.com:8443", "http://registry.company.com:8080/npm/", "https://registry.company.com:8443/npm/"],
        ["http://registry.company.com", "http://registry.company.com/npm/", "http://registry.company.com/npm/"],
        ["https://registry.company.com", "http://other.company.com/npm/", "http://other.company.com/npm/"],
        ["http://registry.npmjs.org", "http://registry.npmjs.org/", "https://registry.npmjs.org/"]
    ])("Should, with %s in the configuration, map %s to %s", (registry, url, expectedUrl) => {
        setRegistriesConfiguration(true, [new URL(registry)]);

        expect(upgradeToHttps(new URL(url)).toString()).toEqual(expectedUrl);
    });

    it("Should keep HTTP for a host that the configuration also lists with http://", () => {
        setRegistriesConfiguration(false, [new URL("https://registry.company.com"), new URL("http://registry.company.com:8080")]);

        expect(upgradeToHttps(new URL("http://registry.company.com:8080/")).toString()).toEqual("http://registry.company.com:8080/");
    });
});

describe("Test registries configuration", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("Should support only npmjs by default", () => {
        expect(isRegistrySupported(NPMJS_REGISTRY_URL)).toBeTruthy();
        expect(isRegistrySupported(new URL("https://some.registry.com"))).toBeFalsy();
    });
    it("Should support any registry, when allRegistries is set to true", () => {
        setRegistriesConfiguration(true);

        expect(isRegistrySupported(NPMJS_REGISTRY_URL)).toBeTruthy();
        expect(isRegistrySupported(new URL("https://some.registry.com"))).toBeTruthy();
    });
    it("Should support specific registry, when set", () => {
        setRegistriesConfiguration(false, [new URL("https://some.registry.com")]);

        expect(isRegistrySupported(NPMJS_REGISTRY_URL)).toBeTruthy();
        expect(isRegistrySupported(new URL("https://some.registry.com"))).toBeTruthy();
        expect(isRegistrySupported(new URL("https://other.registry.com"))).toBeFalsy();
    });
    it("Should return false if registry is missing", () => {
        setRegistriesConfiguration(false);

        expect(isRegistrySupported({} as URL)).toBeFalsy();
    });
});
