import { Router } from 'express';
import {
  createProjectEnvironment, EnvironmentRequestError, listProjectEnvironments,
} from '../services/project-environment.service';
import { errorResponse, successResponse } from '../utils/response';

export function createProjectEnvironmentRouter() {
  const router = Router();
  const path = '/releases/projects/:project/environments';
  router.all(path, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (res.locals.controlPlaneRole !== 'admin' || res.locals.adminAuthRequired !== true) {
      res.status(403).json(errorResponse('需要管理员权限', 403));
      return;
    }
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.json(successResponse(await listProjectEnvironments(req.params.project)));
      } else if (req.method === 'POST') {
        const body = req.body;
        if (!body || typeof body.label !== 'string' || Object.keys(body).some(key => key !== 'label')) {
          throw new EnvironmentRequestError(400, '请只提交环境标识 label');
        }
        res.status(201).json(successResponse(await createProjectEnvironment(req.params.project, body.label)));
      } else {
        res.set('Allow', 'GET, HEAD, POST').status(405).json(errorResponse('不支持此操作', 405));
      }
    } catch (error) {
      if (error instanceof EnvironmentRequestError) {
        res.status(error.statusCode).json(errorResponse(error.message, error.statusCode));
        return;
      }
      next(error);
    }
  });
  return router;
}
