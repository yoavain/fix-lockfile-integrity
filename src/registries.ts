export const NPMJS_REGISTRY_URL: URL = new URL("https://registry.npmjs.org");

let registriesHostNames: Set<string> = new Set<string>([NPMJS_REGISTRY_URL.hostname]);
let allRegistries: boolean = false;

export const setRegistriesConfiguration = (setAllRegistries: boolean, newRegistries?: URL[]): void => {
    allRegistries = setAllRegistries;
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
 * Returns the HTTPS URL of the npmjs registry. An old lock file can hold an "http://" URL, and the hash must not come over plain HTTP.
 * Another registry stays as is, because it may not support HTTPS
 *
 * @param url       registry URL
 */
export const upgradeToHttps = (url: URL): URL => {
    if (url.hostname !== NPMJS_REGISTRY_URL.hostname) {
        return url;
    }
    const secureUrl: URL = new URL(url.href);
    secureUrl.protocol = "https:";
    secureUrl.port = "";
    return secureUrl;
};
