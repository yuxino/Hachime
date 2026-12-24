import { isPreviewId } from './project';

export function isVersionTag(tag: unknown): tag is string {
  return typeof tag === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._+/-]{0,47}$/u.test(tag);
}

// Display only. A tag or a short hash need not be unique, so actions always
// use a complete preview identifier or a project-scoped internal reference.
export function versionLabel(previewId: string | null, info?: Record<string, unknown> | null): string | null {
  for (const tag of [info?.tag, info?.gitTag, info?.releaseTag]) {
    if (isVersionTag(tag)) return tag;
  }
  for (const hash of [info?.gitCommit, info?.commit, info?.sha]) {
    if (typeof hash === 'string' && /^[a-f\d]{7,64}$/i.test(hash)) return hash.slice(0, 8).toLowerCase();
  }
  return isPreviewId(previewId) ? previewId.slice(0, 10) : null;
}
