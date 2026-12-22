import { Router } from 'express';
import { githubReleaseIdentityService, GitHubReleaseIdentityError, GitHubReleaseIdentityUnavailableError } from '../services/github-release-identity.service';
import { githubReleaseTriggerService, GitHubReleaseTriggerError } from '../services/github-release-trigger.service';
import { errorResponse, successResponse } from '../utils/response';

/** This endpoint accepts a GitHub job identity, never an admin or release token. */
export function createGithubReleaseRouter(dependencies = {
  identity: githubReleaseIdentityService,
  trigger: githubReleaseTriggerService,
}) {
  const router = Router();
  router.post('/', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.vary('Authorization');
    const token = req.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token || token.length > 16_384) {
      res.status(401).json(errorResponse('需要 GitHub Actions 身份凭据', 401));
      return;
    }
    if (!req.body || Array.isArray(req.body) || Object.keys(req.body).some(key => key !== 'action') ||
      !['start', 'status'].includes(req.body.action)) {
      res.status(400).json(errorResponse('action 必须是 start 或 status', 400));
      return;
    }
    try {
      const identity = await dependencies.identity.verify(token);
      const result = await dependencies.trigger.trigger(identity, req.body.action);
      res.json(successResponse(result));
    } catch (error) {
      if (error instanceof GitHubReleaseIdentityUnavailableError) {
        res.setHeader('Retry-After', '30');
        res.status(503).json(errorResponse('GitHub 身份验证服务暂时不可用，请稍后重试', 503));
        return;
      }
      if (error instanceof GitHubReleaseIdentityError) {
        res.status(401).json(errorResponse('GitHub Actions 身份验证失败', 401));
        return;
      }
      if (error instanceof GitHubReleaseTriggerError) {
        res.status(error.statusCode).json(errorResponse(error.message, error.statusCode));
        return;
      }
      next(error);
    }
  });
  return router;
}
