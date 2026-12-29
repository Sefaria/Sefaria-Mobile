/**
 * Texts like the Zohar number their segments continuously between sections. In the offline library such a section is
 * padded with empty segments (Introduction 2 begins with segment 4), while the API returns it without the padding.
 */
import React from 'react';
import { Alert } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import md5 from 'md5';
import * as FileSystem from 'expo-file-system/legacy';
import { unzip } from 'react-native-zip-archive';
import Sefaria from '../sefaria';
import ReaderApp from '../ReaderApp';
import TestContextWrapper from '../TestContextWrapper';

const EN = 'Soncino';
const HE = 'Vocalized';

jest.mock('react-native-zip-archive', () => ({unzip: jest.fn()}));

// a different title in each test, since loaded books are cached for the whole session
const writeFile = (path, content) => FileSystem.writeAsStringAsync(encodeURI(path), content);  // paths are encoded on iOS

const addOfflineBook = (title) => {
  const versions = [{versionTitle: EN, language: 'en'}, {versionTitle: HE, language: 'he'}];
  const write = (name, data) => writeFile(`/${name}.json`, JSON.stringify(data));
  const addSection = (n, padding, next, prev) => {
    const ref = `${title} ${n}`;
    const pad = Array(padding).fill(null);
    write(`${ref}.metadata`, {ref, sectionRef: ref, heRef: ref, indexTitle: title, heTitle: title, next, prev, versions, links: []});
    write(`${ref}.${md5(EN).substring(0, 8)}.en`, [...pad, `en ${n}a`, `en ${n}b`]);
    write(`${ref}.${md5(HE).substring(0, 8)}.he`, [...pad, `he ${n}a`, `he ${n}b`]);
  };
  addSection(1, 0, `${title} 2`, null);
  addSection(2, 2, null, `${title} 1`);
  write(`${title}_index`, {
    title, schema: {}, versions: [
      {versionTitle: EN, language: 'en', isSource: false, direction: 'ltr'},
      {versionTitle: HE, language: 'he', isSource: true, direction: 'rtl'},
    ],
  });
  writeFile(`/library/${title}.zip`, '');
  Sefaria.booksDict[title] = 1;
};

const flush = async () => { for (let i = 0; i < 20; i++) { await new Promise(resolve => setImmediate(resolve)); } };

const apiResponse = json => Promise.resolve({status: 200, json: () => Promise.resolve(json)});

beforeEach(() => {
  FileSystem.clear();
  unzip.mockReset();
  unzip.mockImplementation(() => Promise.resolve());
  global.fetch = jest.fn(() => apiResponse({versions: []}));
});

test('offline sections are loaded without their padding, like from the API', async () => {
  const title = 'Padded Book';
  addOfflineBook(title);
  const {textContent} = await Sefaria.offlineOnline.loadText(`${title} 2`, true);
  expect(textContent.content).toEqual([
    {segmentNumber: '3', text: 'en 2a', he: 'he 2a'},
    {segmentNumber: '4', text: 'en 2b', he: 'he 2b'},
  ]);
  const {result} = await Sefaria.offlineOnline.loadText(`${title} 2:4`, false);
  expect([result.en.trim(), result.he.trim()]).toEqual(['en 2b', 'he 2b']);
});

test('segments that are really empty are kept', async () => {
  const title = 'Empty Segment Book';
  addOfflineBook(title);
  await writeFile(`/${title} 2.${md5(EN).substring(0, 8)}.en.json`, JSON.stringify([null, null, '', 'en 2b']));
  await writeFile(`/${title} 2.${md5(HE).substring(0, 8)}.he.json`, JSON.stringify([null, null, '', 'he 2b']));
  const {textContent} = await Sefaria.offlineOnline.loadText(`${title} 2`, true);
  expect(textContent.content.map(s => [s.segmentNumber, s.text])).toEqual([['3', ''], ['4', 'en 2b']]);
});

describe('translations', () => {
  test('a section loaded while the index is loading waits for it', async () => {
    const title = 'Slow Index Book';
    addOfflineBook(title);
    await Sefaria.offlineOnline.loadText(`${title} 2`, true);
    let finishUnzip;
    unzip.mockImplementation(() => new Promise(resolve => { finishUnzip = resolve; }));
    const index = Sefaria.offlineOnline.textToc(title);
    const translations = Sefaria.offlineOnline.loadTranslations(`${title} 2`, true);
    await flush();
    finishUnzip();
    await index;
    expect((await translations).versions.map(v => [v.versionTitle, v.text])).toEqual([[EN, ['en 2a', 'en 2b']]]);
    expect(unzip).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  test('falls back on the API when version details are missing', async () => {
    const title = 'Broken Index Book';
    addOfflineBook(title);
    await writeFile(`/${title}_index.json`, '{"title": "trunc');
    await Sefaria.offlineOnline.loadText(`${title} 2`, true);
    await Sefaria.offlineOnline.textToc(title);
    fetch.mockImplementation(() => apiResponse({
      versions: [{versionTitle: EN, language: 'en', text: ['en 2a', 'en 2b']}],
    }));
    const {versions} = await Sefaria.offlineOnline.loadTranslations(`${title} 2`, true);
    expect(versions[0].text).toEqual(['en 2a', 'en 2b']);
  });

  test('versions with missing details do not hide the translations found offline', async () => {
    const title = 'Partial Index Book';
    addOfflineBook(title);
    await writeFile(`/${title}_index.json`, JSON.stringify({
      title, schema: {}, versions: [{versionTitle: EN, language: 'en', isSource: false, direction: 'ltr'}],
    }));
    await Sefaria.offlineOnline.loadText(`${title} 2`, true);
    await Sefaria.offlineOnline.textToc(title);
    const expected = [[EN, ['en 2a', 'en 2b']]];
    const offline = await Sefaria.offlineOnline.loadTranslations(`${title} 2`, false);
    expect(offline.versions.map(v => [v.versionTitle, v.text])).toEqual(expected);

    // also when online, if the API fails
    jest.spyOn(Sefaria.api, 'translations').mockRejectedValueOnce('Return to Nav');
    const online = await Sefaria.offlineOnline.loadTranslations(`${title} 2`, true);
    expect(online.versions.map(v => [v.versionTitle, v.text])).toEqual(expected);
    // but with nothing found offline, the failure isn't hidden
    Sefaria.api.translations.mockRejectedValueOnce('Return to Nav');
    await expect(Sefaria.offlineOnline.loadTranslations('Unknown Book 1', true)).rejects.toBe('Return to Nav');
    Sefaria.api.translations.mockRestore();
  });

  test('stop waiting for an index that failed to load again after "Try again"', async () => {
    const title = 'Failing Index Book';
    addOfflineBook(title);
    await writeFile(`/${title}_index.json`, '');
    await Sefaria.offlineOnline.loadText(`${title} 2`, true);
    fetch.mockImplementation(() => Promise.reject(new Error('no internet')));
    // the user presses "Try again" on the first alert and "Cancel" on the second
    const alert = jest.spyOn(Alert, 'alert')
      .mockImplementationOnce((title, message, buttons) => buttons[1].onPress())
      .mockImplementationOnce((title, message, buttons) => buttons[0].onPress());
    const index = Sefaria.offlineOnline.textToc(title).catch(() => 'failed');
    const translations = Sefaria.offlineOnline.loadTranslations(`${title} 2`, false);
    expect(await index).toBe('failed');
    expect(await translations).toEqual({versions: []});
    expect(alert).toHaveBeenCalledTimes(2);
    alert.mockRestore();
  });

  test('offline with nothing available gives an empty list of versions', async () => {
    expect(await Sefaria.offlineOnline.loadTranslations('Unknown Book 1', false)).toEqual({versions: []});
  });

  describe('in ReaderApp', () => {
    const getReader = async (state) => {
      let inst;
      await act(async () => { inst = renderer.create(<TestContextWrapper passContextToChildren child={ReaderApp} childProps={{showErrorBoundary: jest.fn()}} />); });
      const reader = inst.root.findByType(ReaderApp).instance;
      await act(async () => { reader.setState(state); });
      return reader;
    };
    const response = {versions: [{versionTitle: EN, language: 'en', text: ['en 2a', 'en 2b']}]};
    afterEach(() => { jest.restoreAllMocks(); });

    test('update the selected segment when they arrive after it was pressed', async () => {
      jest.spyOn(Sefaria.offlineOnline, 'loadTranslations').mockResolvedValue(response);
      const reader = await getReader({
        data: [[{segmentNumber: '3'}, {segmentNumber: '4'}]], sectionArray: ['Zohar 2'], sectionHeArray: ['Zohar 2'],
        segmentRef: 'Zohar 2:4', segmentIndexRef: 1, sectionIndexRef: 0, translations: [], currentTranslations: {versions: []},
      });
      await act(async () => { await reader.loadTranslations('Zohar 2'); });
      expect(reader.state.currentTranslations.versions.map(v => v.text)).toEqual(['en 2b']);
    });

    test('of a section that is no longer open are ignored', async () => {
      jest.spyOn(Sefaria.offlineOnline, 'loadTranslations').mockResolvedValue(response);
      const reader = await getReader({data: [[]], sectionArray: ['Genesis 1'], translations: []});
      await act(async () => { await reader.loadTranslations('Zohar 2'); });
      expect(reader.state.translations).toEqual([]);
    });
  });
});
