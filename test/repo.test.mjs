import assert from 'node:assert/strict';
import test from 'node:test';

import { ensureRepo, repoNameFor, uploadFiles, validateRepoName } from '../lib/repo.mjs';

function response(status, data) {
  return { status, ok: status >= 200 && status < 300, async json() { return data; } };
}

test('ensureRepo tolerates an existing repo (422) and returns the default branch', async () => {
  const fake = async (url) => {
    if (url.endsWith('/user/repos')) return response(422, { message: 'exists' });
    if (url.endsWith('/repos/u/r')) return response(200, { default_branch: 'main' });
    return response(404, {});
  };
  const repo = await ensureRepo({ token: 't', owner: 'u', name: 'r', fetchImpl: fake });
  assert.equal(repo.defaultBranch, 'main');
});

test('validateRepoName rejects a slash/owner-prefixed value, accepts a bare name', () => {
  assert.throws(() => validateRepoName('fubai-fenzhi/dsh-publish-helper'), /不能含斜杠/);
  assert.throws(() => validateRepoName(''), /不能为空/);
  assert.throws(() => validateRepoName('..x'), /无效/);
  assert.equal(validateRepoName(' dsh-publish-helper '), 'dsh-publish-helper');
});

test('repoNameFor normalizes owner/name, rejects other owners, and derives defaults', () => {
  assert.equal(repoNameFor({ repo: 'fubai-fenzhi/dsh-publish-helper', login: 'fubai-fenzhi' }), 'dsh-publish-helper');
  assert.equal(repoNameFor({ repo: '@fubai-fenzhi/dsh-gate', login: 'fubai-fenzhi' }), 'dsh-gate');
  assert.throws(() => repoNameFor({ repo: 'other/x', login: 'fubai-fenzhi' }), /owner 必须是当前登录账号/);
  assert.equal(repoNameFor({ repo: 'my-repo', login: 'u' }), 'my-repo');
  assert.equal(repoNameFor({ pkg: { name: '@u/pkg' }, login: 'u' }), 'pkg');
  assert.equal(repoNameFor({ pkg: { name: 'x', repository: { url: 'git+https://github.com/u/real-repo.git' } }, login: 'u' }), 'real-repo');
});

test('ensureRepo refuses a slashed name before calling GitHub (no accidental repo creation)', async () => {
  let calls = 0;
  const fake = async () => { calls += 1; return response(200, {}); };
  await assert.rejects(
    () => ensureRepo({ token: 't', owner: 'u', name: 'fubai-fenzhi/dsh-x', fetchImpl: fake }),
    /不能含斜杠/,
  );
  assert.equal(calls, 0);
});

test('uploadFiles creates and updates a file', async () => {
  const methods = [];
  const fake = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    methods.push(method);
    if (method === 'GET') return response(200, { sha: 'abc' });
    return response(201, { content: {} });
  };
  const written = await uploadFiles({
    token: 't',
    owner: 'u',
    name: 'r',
    files: [{ path: 'lib/a.js', content: 'eA==' }],
    fetchImpl: fake,
  });
  assert.deepEqual(written, ['lib/a.js']);
  assert.deepEqual(methods, ['GET', 'PUT']);
});
