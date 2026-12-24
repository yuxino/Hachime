import axios from 'axios';
import type { RequestHandler } from 'express';
import type { Readable } from 'node:stream';
import { buildManagedOssPrefix, buildReleasePrefixPublicUrl } from '../config/release';
import { manifestByteLimit as byteLimit, readManifest } from '../utils/release-manifest';
export { readManifest } from '../utils/release-manifest';
import { releaseService } from '../services/release.service';
import { fetchManagedRelease } from '../utils/managed-release-http';
import { isPreviewId } from '../utils/project';
import { errorResponse, successResponse } from '../utils/response';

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
