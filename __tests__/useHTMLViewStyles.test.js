import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { GlobalStateContext, DEFAULT_STATE } from '../StateManager';
import { useHTMLViewStyles } from '../useHTMLViewStyles';

const tagsStylesFor = textType => {
  let result;
  const Probe = () => { result = useHTMLViewStyles(false, textType); return null; };
  act(() => {
    renderer.create(<GlobalStateContext.Provider value={DEFAULT_STATE}><Probe /></GlobalStateContext.Provider>);
  });
  return result.tagsStyles;
};

describe('useHTMLViewStyles italics', () => {
  test('Hebrew <i> and <em> are upright, since the Hebrew fonts have no italic face', () => {
    const { i, em } = tagsStylesFor('hebrew');
    expect([i.fontStyle, em.fontStyle]).toEqual(['normal', 'normal']);
  });
  test('English <i> and <em> stay italic', () => {
    const { i, em } = tagsStylesFor('english');
    expect([i.fontStyle, em.fontStyle]).toEqual(['italic', 'italic']);
  });
});
