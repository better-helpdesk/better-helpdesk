// @vitest-environment jsdom
import { describe, expect, it, onTestFinished } from 'vitest';

import { adminCss } from '../admin/styles';
import { widgetCss } from '../widget/styles';

// The defaults block is the first rule; the widget also keeps its dark defaults
// and the redactor's fixed overlay.
const themed = (css: string) =>
  css
    .replace(/^\s*[^{]+\{[^}]*\}/, '')
    .replace(/@media \(prefers-color-scheme: dark\) \{[^}]*\}\s*\}/, '')
    .replace(/\.redact \{[^}]*\}/, '');

describe.each([
  ['admin', adminCss],
  ['widget', widgetCss],
])('%s stylesheet', (_, css) => {
  it('takes every colour from a token', () => {
    expect(
      themed(css).match(
        /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![\w-])(?:white|black)(?![\w-])/gi
      )
    ).toBeNull();
  });

  it('derives every radius from the radius token', () => {
    const literal = [...themed(css).matchAll(/radius:([^;]+);/g)]
      .map(([, value = '']) =>
        value
          .replace(/min\(\d+px,[^)]*\)|\b(?:0|50%|999px)(?=\s|$)/g, '')
          .trim()
      )
      .filter(Boolean)
      .filter(value => /\d+px/.test(value));
    expect(literal).toEqual([]);
  });

  it('shows a pointer on every control that takes a click, and none on a disabled one', () => {
    const style = document.createElement('style');
    style.textContent = css;
    const root = document.createElement('div');
    root.className = 'sa';
    root.innerHTML = `
      <button>Send</button>
      <select><option>Open</option></select>
      <details><summary>Company</summary></details>
      <label><input type="checkbox"> Select</label>
      <label><input type="radio"> Everyone</label>`;
    document.head.append(style);
    document.body.append(root);
    onTestFinished(() => {
      style.remove();
      root.remove();
    });
    const withPointer = (disabled: boolean) => {
      const all = [
        ...root.querySelectorAll('button, select, summary, input, label'),
      ];
      for (const el of all) el.toggleAttribute('disabled', disabled);
      return all
        .filter(el => getComputedStyle(el).cursor === 'pointer')
        .map(el => el.localName);
    };
    expect(withPointer(false)).toEqual([
      'button',
      'select',
      'summary',
      'label',
      'input',
      'label',
      'input',
    ]);
    expect(withPointer(true)).toEqual(['summary']);
  });
});
