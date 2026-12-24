import * as FileSystem from 'expo-file-system/legacy';
import { packageSetupProtocol, FILE_DIRECTORY } from '../DownloadControl';

test('the library directory is created without asking for its info, which would size every file in it', async () => {
  FileSystem.getInfoAsync.mockClear();
  FileSystem.makeDirectoryAsync.mockClear();
  await packageSetupProtocol().catch(() => {});  // no packages.json here; the directory comes first
  expect(FileSystem.makeDirectoryAsync).toHaveBeenCalledWith(FILE_DIRECTORY, { intermediates: true });
  expect(FileSystem.getInfoAsync.mock.calls.map(([uri]) => uri)).not.toContain(FILE_DIRECTORY);
});
