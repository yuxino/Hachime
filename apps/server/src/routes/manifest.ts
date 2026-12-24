import axios from 'axios';
import type { RequestHandler } from 'express';
import type { Readable } from 'node:stream';
import { buildManagedOssPrefix, buildReleasePrefixPublicUrl } from '../config/release';
import { normalizeUploadRelativePath } from '../services/oss-upload.service';
import { releaseService } from '../services/release.service';
import { fetchManagedRelease } from '../utils/managed-release-http';
import { isPreviewId } from '../utils/project';
import { errorResponse, successResponse } from '../utils/response';

const byteLimit = 5 * 1024 * 1024;
type Target = { project: string; previewId: string; version: number };

// The uploaded manifest belongs to a project, not to the control plane.
// Never proxy arbitrary storage URLs or echo its private build information.
export function readManifest(text: string, build: Target) {
  const data = JSON.parse(text);
  if (
    data?.project !== build.project ||
    (data.previewId === undefined && data.version === undefined) ||
    (data.previewId !== undefined && data.previewId !== build.previewId) ||
    (data.version !== undefined && data.version !== build.version) ||
    !Array.isArray(data.files) ||
    data.files.length > 50000
  )
    throw new Error('Invalid manifest');
  const files = new Set<string>();
  for (const file of data.files) {
    if (
      normalizeUploadRelativePath(file) !== file ||
      files.has(file) ||
      /^[a-z][a-z0-9+.-]*:/i.test(file) ||
      /[?#]/.test(file)
    )
      throw new Error('Invalid file path');
    files.add(file);
  }
  const when = typeof data.uploadedAt === 'string' ? Date.parse(data.uploadedAt) : NaN;
  return {
    project: build.project,
    ...(data.previewId ? { previewId: build.previewId } : { version: build.version }),
    files: [...files],
    uploadedAt: Number.isFinite(when) ? new Date(when).toISOString() : null,
  };
}

export const artifactManifest: RequestHandler = async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (res.locals.controlPlaneRole !== 'admin' || res.locals.adminAuthRequired !== true) {
    res.sendStatus(403);
    return;
  }
  const { project, version } = req.params;
  try {
    const build = isPreviewId(version)
      ? await releaseService.findPreviewTarget(version)
      : /^[1-9]\d{0,9}$/.test(version)
        ? await releaseService.findVersionTarget(project, Number(version))
        : null;
    if (!build || build.project !== project) {
      res.status(404).json(errorResponse('构建不存在', 404));
      return;
    }
    const url = buildReleasePrefixPublicUrl(buildManagedOssPrefix(project, build.version)) + 'meta.json';
    const { data } = await fetchManagedRelease<Readable>(url, {
      responseType: 'stream',
      timeout: 7000,
      maxContentLength: byteLimit,
    });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of data) {
        size += chunk.length;
        if (size > byteLimit) throw new Error('Too large');
        chunks.push(chunk);
      }
      res.json(
        successResponse(
          readManifest(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), build),
        ),
      );
    } catch {
      res.status(422).json(errorResponse('无法解析此版本的产物清单', 422));
    }
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status === 404 ? 404 : 502;
      res.status(status).json(errorResponse('无法读取此版本的产物清单', status));
      return;
    }
    next(error);
  }
};
