import * as cheerio from 'cheerio';
import {
  buildReleaseIndexUrl,
  resolveReleasePublicUrl,
} from '../config/release';
import { BuildRelease } from '../entities/build-release.entity';
import { fetchManagedRelease } from './managed-release-http';

function resolveAssetUrl(baseUrl: string | null | undefined, assetPath: string | null | undefined) {
  if (!baseUrl || !assetPath) {
    return null;
  }

  try {
    return new URL(assetPath, baseUrl).toString();
  } catch {
    return null;
  }
}

function getReleasePublicUrl(release: BuildRelease) {
  return resolveReleasePublicUrl(release);
}

function getReleaseIndexUrl(release: BuildRelease) {
  return buildReleaseIndexUrl(release.ossPrefix, getReleasePublicUrl(release));
}

function resolveReleaseAssetUrl(release: BuildRelease, assetPath: string | null | undefined) {
  if (!assetPath) {
    return null;
  }

  const trimmed = assetPath.trim();
  if (!trimmed) {
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const publicUrl = getReleasePublicUrl(release);
  const indexUrl = getReleaseIndexUrl(release);

  if (trimmed.startsWith('/')) {
    const normalizedPath = trimmed.replace(/^\/+/, '');
    return resolveAssetUrl(publicUrl, normalizedPath);
  }

  return resolveAssetUrl(indexUrl || publicUrl, trimmed);
}

export async function resolveReleaseIconUrl(release: BuildRelease): Promise<string | null> {
  const indexUrl = getReleaseIndexUrl(release);
  const fallbackIconUrl = resolveReleaseAssetUrl(release, '/favicon.ico');

  if (!indexUrl) {
    return fallbackIconUrl;
  }

  try {
    const response = await fetchManagedRelease(indexUrl, {
      timeout: 10000,
      responseType: 'text',
    });

    const $ = cheerio.load(response.data);
    const candidates = $('link[rel]')
      .toArray()
      .map((element) => ({
        rel: ($(element).attr('rel') || '').toLowerCase(),
        href: $(element).attr('href') || '',
      }))
      .filter((item) => item.href && item.rel.includes('icon'))
      .sort((left, right) => {
        const leftScore = left.rel === 'icon' ? 0 : left.rel.includes('shortcut') ? 1 : 2;
        const rightScore = right.rel === 'icon' ? 0 : right.rel.includes('shortcut') ? 1 : 2;
        return leftScore - rightScore;
      });

    for (const candidate of candidates) {
      const iconUrl = resolveReleaseAssetUrl(release, candidate.href);
      if (iconUrl) {
        return iconUrl;
      }
    }
  } catch {
    return fallbackIconUrl;
  }

  return fallbackIconUrl || resolveReleaseAssetUrl(release, '/favicon.ico');
}
