import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const sliceBetween = (startMarker, endMarker) => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing markers ${startMarker} / ${endMarker}`);
  return source.slice(start, end);
};

const npmBlock = sliceBetween("name: 'publish_npm'", "name: 'publish_tag'");
const tagBlock = sliceBetween("name: 'publish_tag'", "name: 'publish_org'");

test('publish_tag only marks the version: approval stays approved, no published transition', () => {
  // The tag is a version marker. It must not call markReleasePublished; that
  // would flip the release request to published before npm is actually published.
  assert.doesNotMatch(tagBlock, /markReleasePublished/);
  assert.match(tagBlock, /assertReleaseAllowed/);
  assert.match(tagBlock, /releasePackage/);
});

test('publish_npm marks the release published only after publishDirectory succeeds', () => {
  assert.match(npmBlock, /publishDirectory/);
  assert.match(npmBlock, /markReleasePublished/);
  assert.ok(
    npmBlock.indexOf('publishDirectory') < npmBlock.indexOf('markReleasePublished'),
    'markReleasePublished must run after publishDirectory',
  );
});
