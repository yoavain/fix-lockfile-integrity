export const NPMJS_REGISTRY_URL: URL = new URL("https://registry.npmjs.org");

let configuredRegistries: URL[] = [];
let registriesHostNames: Set<string> = new Set<string>([NPMJS_REGISTRY_URL.hostname]);
let allRegistries: boolean = false;

export const setRegistriesConfiguration = (setAllRegistries: boolean, newRegistries?: URL[]): void => {
    allRegistries = setAllRegistries;
    configuredRegistries = newRegistries ?? [];
    registriesHostNames = new Set<string>([NPMJS_REGISTRY_URL.hostname]);
    if (newRegistries?.length) {
        newRegistries.forEach((registryUrl: URL) => registriesHostNames.add(registryUrl.hostname));
    }
};

export const isRegistrySupported = (url: URL): boolean => {
    if (!url?.hostname) {
        return false;
    }
    return allRegistries || registriesHostNames.has(url.hostname);
};

/**
 * Returns the HTTPS URL of a registry that is known to support HTTPS: npmjs, and a registry that the configuration lists with "https://".
 * An old lock file can hold an "http://" URL, and the hash must not come over plain HTTP.
 * Another registry stays as is, because it may not support HTTPS
 *
 * @param url       registry URL
 */
export const upgradeToHttps = (url: URL): URL => {
    const isNpmjs: boolean = url.hostname === NPMJS_REGISTRY_URL.hostname;
    const isHttpConfigured: boolean = configuredRegistries.some((registry: URL) => registry.protocol === "http:" && registry.host === url.host);
    if (url.protocol !== "http:" || (isHttpConfigured && !isNpmjs)) {
        return url;
    }
    const secureRegistry: URL | undefined = [NPMJS_REGISTRY_URL, ...configuredRegistries]
        .find((registry: URL) => registry.protocol === "https:" && registry.hostname === url.hostname);
    if (!secureRegistry) {
        return url;
    }
    const secureUrl: URL = new URL(url.href);
    secureUrl.protocol = "https:";
    secureUrl.port = secureRegistry.port;
    return secureUrl;
};
