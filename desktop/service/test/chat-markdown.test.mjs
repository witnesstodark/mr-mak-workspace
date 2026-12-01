import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { chatMarkdown, chatMarkdownPlugins } from '../../../src/lib/chat-markdown.ts';

const render = text => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: chatMarkdownPlugins }, chatMarkdown(text)));

test('A numbered list under a heading line stays a list, as the terminal shows it', () => {
  const html = render('1. First\n2. Second\n\n**Tier 0 and the slice**\n5. Shared benches? **A** yes\n6. Storage? **B** chest\n7. Materials? **C** raw');
  assert.match(html, /<strong>Tier 0 and the slice<\/strong><\/p>\s*<ol start="5">/);
  assert.equal((html.match(/<li>/g) || []).length, 5);
});

test('Single line breaks in a message stay line breaks', () => {
  const html = render('Let us apply both\nOnly the sapper digs trenches\n-connect to the project');
  assert.equal((html.match(/<br\/>/g) || []).length, 2);
  assert.match(html, /<p>Let us apply both<br\/>\nOnly the sapper digs trenches<br\/>\n-connect to the project<\/p>/);
});

test('Lists and code blocks keep their own shape', () => {
  const text = '1. One\n2. Two\n   more\n3. Three\n\n```\nline one\n5. not a list\n```';
  assert.equal(chatMarkdown(text), text);
  const html = render(text);
  assert.equal((html.match(/<li>/g) || []).length, 3);
  assert.match(html, /<code>line one\n5\. not a list\n<\/code>/);
});
