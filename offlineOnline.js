/**
 * File for functions that can either load data from offline library or API, depending on which one exists
 * Prefers offline library data
 */

import {ERRORS} from "./errors";
import {
    loadTextIndexOffline,
    loadTextOffline,
    loadLinksOffline,
    getOfflineVersionObjectsAvailable,
    getAllTranslationsOffline,
    textFromRefData,
} from "./offline";
import api from "./api";


export const loadText = function(ref, context, versions, fallbackOnDefaultVersions=true, failSilently=false) {
    /**
     if `context`, only return section no matter what. default is true
     versions is object with keys { en, he } specifying version titles of requested ref
     Returns a promise that resolves to an object with either:
        {textContent, links: array} if context is truthy
        {result: LinkContent} if context is falsy
     */
    if (typeof context === "undefined") { context = true; }
    return loadTextOffline(ref, versions, fallbackOnDefaultVersions)
        .then(({textContent, links}) => {
            if (textContent?.missingLangs?.length) {
                throw ERRORS.MISSING_OFFLINE_DATA;
            }
            if (!context) {
                const result = textFromRefData(textContent);
                return {result};
            }

            return {textContent, links};
        })
        .catch(error => {
            if (error === ERRORS.MISSING_OFFLINE_DATA) {
                // Expected case: the text isn't downloaded offline, so fall back to the API.
                return api.textApi(ref, context, versions, failSilently)
                    .then(data => {
                        api.processTextApiData(ref, context, versions, data);
                        return data;
                    })
            }
            // Unexpected: offline loading failed for a reason other than "not downloaded"
            // (e.g. a bug while parsing/assembling the offline file, or a corrupt file).
            console.error("Unexpected error while loading text from offline library (not a MISSING_OFFLINE_DATA miss)", error);
            return Promise.reject(error);
        })
        .catch((error) => {
            return Promise.reject(error);
        })
};

const waitForIndexInProgress = async (ref) => {
    /**
     * Offline version details are cached when the book's index loads. When scrolling to another section right after
     * opening a book, the index may still be loading, and the section would seem to have no versions.
     */
    try {
        await _textTocRequests[Sefaria.textTitleForRef(ref)];
    } catch (error) {
        console.log("Index failed to load", ref, error);
    }
};

export const loadVersions = async (ref) => {
    await waitForIndexInProgress(ref);
    let versions = getOfflineVersionObjectsAvailable(ref);
    if (!versions?.length) {
        versions = await api.versions(ref, true);
    }
    return versions;
};

export const loadTranslations = async (ref, online=true) => {
    await waitForIndexInProgress(ref);
    const offlineTranslations = await getAllTranslationsOffline(ref);
    let translations = offlineTranslations?.translations || {versions: []};
    // Translations are secondary/optional data. Only hit the API when online, so a device
    // that's known to be offline never pops a blocking no-internet alert.
    if (online && (!offlineTranslations || offlineTranslations.missingVersions.length)) {
        try {
            translations = await api.translations(ref);
        } catch (error) {
            // the translations found offline are better than none
            if (!translations.versions.length) { throw error; }
        }
    }
    return translations;
}

export const loadRelated = async function(ref, online) {
    const cached = api._related[ref];
    if (!!cached) { return cached; }
    const loader = online ? api.related : loadLinksOffline;
    const response = await loader(ref);
    api._related[ref] = response;
    return response;
};

const _textToc = {};
const _textTocRequests = {};  // requests in progress, so that simultaneous callers don't each unzip and load the index

export const textToc = function(title) {
    if (title in _textToc) { return Promise.resolve(_textToc[title]); }
    if (!(title in _textTocRequests)) {
        const cacheIndex = data => {
            Sefaria.cacheVersionObjectByTitle(data.versions, title);
            _textToc[title] = data;
            return data;
        };
        _textTocRequests[title] = loadTextIndexOffline(title)
            .then(cacheIndex)
            .catch(() => api._request(title, 'index', true, {}).then(cacheIndex))
            .finally(() => { delete _textTocRequests[title]; });
    }
    return _textTocRequests[title];
};
