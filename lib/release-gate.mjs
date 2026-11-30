import { assertPatchPreauthorized } from './patch-preauth.mjs';
import { assertReleaseApproved } from './coordination.mjs';

const HINT = '(pass patchAuthorized=true + patchReason when the release is patch-only: version bump + docs, '
  + 'no manifest change; or allowUnapproved=true + unapprovedReason for an explicit logged exception)';

function describe(error) {
  return String(error?.message ?? error).replace(/^Error:\s*/, '');
}

/**
 * Decide whether a release may proceed. Order of precedence:
 *  1. an approved workbench release request (normal path),
 *  2. patch pre-authorization (exact patch step, unchanged package.json surfaces,
 *     preflight re-run here, caller-declared reason; logged),
 *  3. an explicit allowUnapproved exception, which must carry unapprovedReason,
 *  4. otherwise block.
 * Returns `{ authorization, id?, receipt? }` so the caller can log which path was used.
 */
export async function assertReleaseAllowed({
  pkg,
  version,
  dir,
  allowUnapproved = false,
  unapprovedReason,
  patchAuthorized = false,
  patchReason,
  url,
  registry,
  fetchImpl = fetch,
  preflight,
  pack,
  runTests,
  snapshots,
} = {}) {
  let approved = null;
  let approvalError = null;
  try {
    approved = await assertReleaseApproved({ pkg, version, url, fetchImpl });
  } catch (error) {
    approvalError = error;
  }
  if (approved) return { ...approved, authorization: 'approved' };

  if (allowUnapproved && !String(unapprovedReason ?? '').trim()) {
    throw new Error('allowUnapproved requires unapprovedReason: an exception without a reason cannot be audited');
  }

  if (patchAuthorized) {
    try {
      const receipt = await assertPatchPreauthorized({
        name: pkg,
        version,
        dir,
        reason: patchReason,
        registry,
        fetchImpl,
        preflight,
        pack,
        runTests,
        snapshots,
      });
      return { id: null, overridden: false, authorization: 'patch-preauth', receipt };
    } catch (error) {
      if (!allowUnapproved) throw new Error(`${describe(error)} ${HINT}`);
      return {
        id: null,
        overridden: true,
        authorization: 'allowUnapproved',
        exceptionReason: String(unapprovedReason).trim(),
        reason: `patch pre-authorization also refused: ${describe(error)}`,
      };
    }
  }

  if (allowUnapproved) {
    return {
      id: null,
      overridden: true,
      authorization: 'allowUnapproved',
      exceptionReason: String(unapprovedReason).trim(),
      reason: approvalError ? describe(approvalError) : null,
    };
  }

  throw new Error(`${approvalError ? describe(approvalError) : `no approved release request for ${pkg}@${version}`} ${HINT}`);
}

/** One-line receipt for tool output, so the authorization path is never ambiguous. */
export function authorizationLine(result) {
  if (!result) return '';
  if (result.authorization === 'patch-preauth') {
    const { from, to, reason } = result.receipt ?? {};
    return `authorization: patch-preauth (${from} -> ${to}; ${reason}; package.json surfaces unchanged; logged)`;
  }
  if (result.authorization === 'allowUnapproved') {
    return `authorization: allowUnapproved (exception: ${result.exceptionReason ?? 'no reason'}; logged)`;
  }
  return `authorization: approved release request #${result.id ?? '-'}`;
}
