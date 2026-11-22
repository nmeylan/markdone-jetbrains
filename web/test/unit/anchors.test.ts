// L1: target of a `#id` link (src/anchors.ts).
import { describe, expect, it } from 'vitest';

import { findAnchor } from '../../src/anchors';

describe('findAnchor', () => {
  it('finds <a id> and <a name> before a heading with the same slug', () => {
    const text = '# Top\n\ntext <a id="top"></a> and <a class="x" name=\'n.1\'></a>\n';
    expect(findAnchor(text, 'top')).toBe(text.indexOf('<a id'));
    expect(findAnchor(text, 'n.1')).toBe(text.indexOf('<a class'));
  });

  it('ignores <a id> inside fenced code', () => {
    const text = '```html\n<a id="x"></a>\n```\n\n# X\n\nlater <a id="x"></a>\n';
    expect(findAnchor(text, 'x')).toBe(text.lastIndexOf('<a id'));
    expect(findAnchor('```\n<a id="y"></a>\n```\n', 'y')).toBeNull();
  });

  it('finds a heading by its GitHub slug', () => {
    const text = 'intro\n\n## Hello, *World*! `code` [link](https://x.y) ##\n\nSetext Title\n---\n';
    expect(findAnchor(text, 'hello-world-code-link')).toBe(text.indexOf('##'));
    expect(findAnchor(text, 'setext-title')).toBe(text.indexOf('Setext'));
    expect(findAnchor('# snake_case and-dash\n', 'snake_case-and-dash')).toBe(0);
  });

  it('keeps Unicode letters', () => {
    expect(findAnchor('# Café Über 日本語\n', 'café-über-日本語')).toBe(0);
  });

  it('adds -1, -2 to duplicate slugs', () => {
    const text = '# A\n\n# A\n\n# A\n';
    expect(findAnchor(text, 'a')).toBe(0);
    expect(findAnchor(text, 'a-1')).toBe(5);
    expect(findAnchor(text, 'a-2')).toBe(10);
    expect(findAnchor(text, 'a-3')).toBeNull();
  });

  it('removes HTML tags from the heading text', () => {
    expect(findAnchor('# Press <kbd>Ctrl</kbd> <a id="k"></a>\n', 'press-ctrl')).toBe(0);
  });

  it('does not match a heading inside fenced code, user-content- or a missing id', () => {
    expect(findAnchor('```\n# Fake\n```\n', 'fake')).toBeNull();
    expect(findAnchor('# X\n', 'user-content-x')).toBeNull();
    expect(findAnchor('# X\n', 'nope')).toBeNull();
  });
});
