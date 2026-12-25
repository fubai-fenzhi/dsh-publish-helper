const API = 'https://api.github.com';

async function api(url, { token, method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await response.json());
    } catch {
      // status-only message
    }
    throw new Error(`GitHub ${response.status} ${url}${detail ? `: ${detail}` : ''}`);
  }
  return response.json();
}

function contentUrl(owner, name, path) {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${API}/repos/${owner}/${name}/contents/${encoded}`;
}

/** A GitHub repository name is a bare name: no slash, no whitespace. */
export function validateRepoName(name) {
  const value = String(name ?? '').trim();
  if (!value) throw new Error('repository name 不能为空');
  if (/[\\/]/.test(value)) throw new Error(`repository name 不能含斜杠（不要传 owner/name）：${value}`);
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value.startsWith('.') || value.length > 100) {
    throw new Error(`repository name 无效：${value}`);
  }
  return value;
}

/**
 * Resolve the repository name for publish_repo.
 * Accepts a bare repo name or owner/name (owner must be the signed-in account), and
 * defaults to the package.json repository name, then the unscoped package name.
 * Never returns a value containing `/`, so GitHub cannot create an owner-prefixed repo.
 */
export function repoNameFor({ repo = '', pkg = {}, login = '' } = {}) {
  let raw = String(repo ?? '').trim();
  if (!raw) {
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const match = /github\.com[/:]([^/]+)\/([^/#]+?)(?:\.git)?$/.exec(String(url ?? '').trim());
    raw = match ? match[2] : String(pkg.name ?? '').replace(/^@[^/]+\//, '');
  }
  if (raw.includes('/')) {
    const parts = raw.split('/').filter(Boolean);
    if (parts.length !== 2) throw new Error(`repo 参数无效（要裸名或 owner/name）：${raw}`);
    let [owner, name] = parts;
    owner = owner.replace(/^@/, '');
    if (login && owner !== login) throw new Error(`repo owner 必须是当前登录账号 ${login}：${raw}`);
    raw = name;
  }
  return validateRepoName(raw);
}

export async function getLogin({ token, fetchImpl } = {}) {
  const user = await api(`${API}/user`, { token, fetchImpl });
  return user.login;
}

/** Create the repository if missing (422 means it already exists) and return its default branch. */
export async function ensureRepo({ token, owner, name, description = '', isPrivate = false, fetchImpl } = {}) {
  const safeName = validateRepoName(name);
  try {
    await api(`${API}/user/repos`, {
      token,
      fetchImpl,
      method: 'POST',
      body: { name: safeName, description, private: isPrivate, auto_init: true },
    });
  } catch (error) {
    if (!String(error).includes(' 422 ')) throw error;
  }
  const repo = await api(`${API}/repos/${owner}/${safeName}`, { token, fetchImpl });
  return { owner, name: safeName, defaultBranch: repo.default_branch ?? 'main' };
}

/** Create or update each file; files carry base64 content. */
export async function uploadFiles({ token, owner, name, files, message, fetchImpl } = {}) {
  const safeName = validateRepoName(name);
  const written = [];
  for (const file of files) {
    let sha;
    try {
      const existing = await api(contentUrl(owner, safeName, file.path), { token, fetchImpl });
      sha = existing.sha;
    } catch {
      sha = undefined;
    }
    await api(contentUrl(owner, safeName, file.path), {
      token,
      fetchImpl,
      method: 'PUT',
      body: {
        message: message ?? `Add ${file.path}`,
        content: file.content,
        ...(sha ? { sha } : {}),
      },
    });
    written.push(file.path);
  }
  return written;
}
