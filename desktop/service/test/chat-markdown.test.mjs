import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { chatMarkdown, chatMarkdownPlugins } from '../../../src/lib/chat-markdown.ts';
import { keepUrl } from '../../../src/components/messageLinks.ts';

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

// The chat views keep drive paths with keepUrl; react-markdown's default would drop them.
const links = text => [...renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: chatMarkdownPlugins, urlTransform: keepUrl }, chatMarkdown(text)))
  .matchAll(/<a href="([^"]*)">(.*?)<\/a>/g)].map(match => [decodeURIComponent(match[1]), match[2]]);
const same = path => [path, path];

test('Absolute paths in a message become links', () => {
  assert.deepEqual(links(String.raw`Saved to E:\MrMak\Mak\docs\report.md, then (see E:/game/out).`), [same(String.raw`E:\MrMak\Mak\docs\report.md`), same('E:/game/out')]);
  assert.deepEqual(links(String.raw`Installed in D:\Mr. Mak Workspace\runtime and it is ready.`), [same(String.raw`D:\Mr. Mak Workspace\runtime`)]);
  assert.deepEqual(links(String.raw`Look in D:\Program Files (x86)\Steam\logs.`), [same(String.raw`D:\Program Files (x86)\Steam\logs`)]);
  assert.deepEqual(links(String.raw`E:\a\b and E:\c`), [same(String.raw`E:\a\b`), same(String.raw`E:\c`)]);
  assert.deepEqual(links('Open file:///E:/game/index.html now'), [same('file:///E:/game/index.html')]);
});

test('A path in backticks links to its closing backtick; code blocks and links stay as they are', () => {
  const exe = String.raw`D:\Mr. Mak Workspace\mrmak-workspace.exe`;
  assert.deepEqual(links(`Run \`${exe}\` now`), [[exe, `<code>${exe}</code>`]]);
  assert.deepEqual(links('`npm run build` and `E: drive`'), []);
  assert.deepEqual(links('```\ncd E:\\game\n```'), []);
  assert.deepEqual(links('[Report](E:/game/report.md) at E:/game/report.md'), [['E:/game/report.md', 'Report'], same('E:/game/report.md')]);
  assert.deepEqual(links('https://example.com/C:/x and a:b'), [same('https://example.com/C:/x')]);
});
