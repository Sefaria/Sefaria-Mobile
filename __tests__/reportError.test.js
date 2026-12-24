import { Alert, Linking, Share } from 'react-native';
import Sefaria from '../sefaria';
import ReaderApp from '../ReaderApp';

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('reportError', () => {
  let app;
  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(Share, 'share').mockResolvedValue({});
    jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    app = new ReaderApp({});
    app.state = { segmentRef: 'Genesis 1:1' };
    app.getDisplayedText = () => 'text';
  });
  afterEach(() => jest.restoreAllMocks());

  test('offers to share the report when no email app can be opened', async () => {
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(false);
    app.reportError();
    await flush();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    Alert.alert.mock.calls[0][2].find(button => button.onPress).onPress();
    const { message } = Share.share.mock.calls[0][0];
    expect(message).toContain('corrections@sefaria.org');
    expect(message).toContain('Genesis 1:1');
  });

  test('shows no alert when the email opens', async () => {
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
    app.reportError();
    await flush();
    expect(Linking.openURL).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
