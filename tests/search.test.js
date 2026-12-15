// Tests for the search engine (run with: npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, SearchIndex, buildSnippet } from '../shared/search.js';

test('tokenize splits latin words and lowercases', () => {
  assert.deepEqual(tokenize('Hello World 42'), ['hello', 'world', '42']);
});

test('tokenize drops punctuation', () => {
  assert.deepEqual(tokenize('a, b! c?'), ['a', 'b', 'c']);
});

test('tokenize produces CJK bigrams', () => {
  const tokens = tokenize('中文测试');
  assert.ok(tokens.includes('中文'));
  assert.ok(tokens.includes('文测'));
  assert.ok(tokens.includes('测试'));
  assert.ok(tokens.includes('试')); // trailing single char
});

test('tokenize keeps latin parts of mixed strings', () => {
  const tokens = tokenize('gpt4中文');
  assert.ok(tokens.includes('gpt4'));
  assert.ok(tokens.includes('中文'));
});

test('index finds documents by content', () => {
  const idx = new SearchIndex();
  idx.add({ id: '1', title: 'Rate limiter', text: 'Design a token bucket rate limiter in Go', type: 'run', provider: 'chatgpt', ts: Date.now() });
  idx.add({ id: '2', title: 'Poem', text: 'Write a haiku about the ocean', type: 'chat', provider: 'claude', ts: Date.now() });
  const hits = idx.search('rate limiter go');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, '1');
});

test('index respects provider and type filters', () => {
  const idx = new SearchIndex();
  idx.add({ id: '1', title: 'A', text: 'shared keyword alpha', type: 'chat', provider: 'chatgpt', ts: 1 });
  idx.add({ id: '2', title: 'B', text: 'shared keyword beta', type: 'run', provider: 'claude', ts: 1 });
  assert.equal(idx.search('shared', { provider: 'claude' }).length, 1);
  assert.equal(idx.search('shared', { type: 'chat' }).length, 1);
  assert.equal(idx.search('shared').length, 2);
});

test('title matches rank above body-only matches', () => {
  const idx = new SearchIndex();
  idx.add({ id: 'body', title: 'Cooking notes', text: 'the word elephant appears here', ts: 1 });
  idx.add({ id: 'title', title: 'Elephant facts', text: 'unrelated body text', ts: 1 });
  const hits = idx.search('elephant');
  assert.equal(hits[0].id, 'title');
});

test('partial queries require a quorum of tokens', () => {
  const idx = new SearchIndex();
  idx.add({ id: '1', title: 'x', text: 'alpha only', ts: 1 });
  idx.add({ id: '2', title: 'y', text: 'alpha beta gamma delta', ts: 1 });
  const hits = idx.search('alpha beta gamma delta');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, '2');
});

test('CJK queries hit bigram postings', () => {
  const idx = new SearchIndex();
  idx.add({ id: '1', title: '对话', text: '今天天气不错，适合出去散步', ts: 1 });
  const hits = idx.search('天气');
  assert.equal(hits.length, 1);
});

test('removing a doc excludes it from results', () => {
  const idx = new SearchIndex();
  idx.add({ id: '1', title: 'x', text: 'unique-word', ts: 1 });
  idx.remove('1');
  assert.equal(idx.search('unique-word').length, 0);
});

test('snippet centers on the match', () => {
  const text = `${'filler '.repeat(30)}needle in haystack ${'tail '.repeat(30)}`;
  const snippet = buildSnippet(text, ['needle']);
  assert.ok(snippet.includes('needle'));
  assert.ok(snippet.startsWith('…') || snippet.length < 200);
});
