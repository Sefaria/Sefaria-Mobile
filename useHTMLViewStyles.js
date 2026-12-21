import { useContext, useCallback } from 'react';
import {Platform} from "react-native";
import { GlobalStateContext, getTheme } from './StateManager';
import { CSS_CLASS_STYLES } from './Misc';
import styles from './Styles.js';

export function useHTMLViewStyles(bilingual, textType) {
    const { themeStr, fontSize, biLayout } = useContext(GlobalStateContext);
    const theme = getTheme(themeStr);
    const isStacked = biLayout === 'stacked';

    const getHTMLViewStyles = useCallback((bilingual, textType) => {
      const isHeb = textType === "hebrew";
      const lineHeightMultiplier = isHeb ? (Platform.OS === 'android' ? 1.333 : 1.25) : 1.15;
      const fontSizeMultiplier = isHeb ? 1 : 0.8;
      // Removed justification for iOS since RN 0.77 no longer justifies Hebrew text to the right. The decision was made that no justification is better than incorrect justification.
      const justifyStyle = {textAlign: (isStacked && Platform.OS === 'android') ? 'justify' : (isHeb ? 'right' : 'left'), direction: (isHeb && Platform.OS === 'android' && isStacked) ? 'rtl' : 'ltr'};
      const lineHeight = fontSize * lineHeightMultiplier;
      const fontSizeScaled = fontSize * fontSizeMultiplier;
      const textStyle = [
        theme.text,
        justifyStyle,
        {
          lineHeight,
        },
      ];
      if (bilingual && textType == "english") {
        if (isStacked) {
          textStyle.push(styles.bilingualEnglishText);
        }
        textStyle.push(theme.bilingualEnglishText);
      }
      const tagsStyles = {
        small: {
          fontSize: fontSize * 0.8 * (textType === "hebrew" ? 1 : 0.8)
        },
        big: {
          fontSize,  // disabling big tags for now because they cause line to get cutoff
        },
        sup : {
          fontSize: fontSize * 0.6 * (textType === "hebrew" ? 1 : 0.8)
        },
        sub : {
          fontSize: fontSize * 0.6 * (textType === "hebrew" ? 1 : 0.8)
        },
        b: {
          fontWeight: 'bold'
        },
        strong: {
          fontWeight: 'bold'
        },
        i: {
          fontStyle: 'italic'
        },
        em: {
          fontStyle: 'italic'
        },
        u: {
          textDecorationLine: 'underline'
        }
      };

      // fontSize used to be in textStyle but apparently that overrides styles in tagsStyles so small tags wouldn't render with smaller fontSize
      const classesStyles = {
        hebrew: {
          ...CSS_CLASS_STYLES.hebrew,
          fontSize: fontSizeScaled,
        },
        english: {
          ...CSS_CLASS_STYLES.english,
          fontSize: fontSizeScaled,
        },
        'info-text': {
          ...CSS_CLASS_STYLES.infoText,
          ...(isHeb && {fontSize: fontSizeScaled * 0.9}),  // like the web's .info-text. not '90%': RenderHTML resolves % against a fixed root size, not the parent
        }
      }
    
      // On Android, the default 'highQuality' line breaker can lay out a line wider than the width it measured,
      // which clips the last word at the end of some lines (seen in Hebrew with bold, vocalized words).
      // 'simple' is the usual workaround for that clipping.
      const textProps = Platform.OS === 'android' ? {textBreakStrategy: 'simple'} : {};
      return {
        classesStyles,
        tagsStyles,
        textStyle: {style: textStyle, ...textProps},
      }
    }, [isStacked, bilingual, textType, fontSize, theme]);
    return getHTMLViewStyles(bilingual, textType);
  };