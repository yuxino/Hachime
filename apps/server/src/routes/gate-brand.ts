import { Router } from 'express';
import { normalizeGateBrand, type GateBrand } from '../services/gate-brand';
import { getGateBrand, setGateBrand } from '../services/gate-brand-settings';
import { errorResponse, successResponse } from '../utils/response';
import type { Provider } from '../services/oidc-provider';

export function gateBrandRouter(provider: Provider) {
  const router = Router();
  router.all('/releases/projects/:project/gate-brand', async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (res.locals.controlPlaneRole !== 'admin' || res.locals.adminAuthRequired !== true) {
      res.sendStatus(403);
      return;
    }
    const { project } = req.params;
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) {
      res.sendStatus(400);
      return;
    }
    try {
      if (req.method === 'PUT') {
        let brand: GateBrand | null;
        try {
          if (
            !req.is('application/json') ||
            !req.body ||
            Object.keys(req.body).length !== 1 ||
            !Object.prototype.hasOwnProperty.call(req.body, 'brand')
          )
            throw new Error();
          brand = req.body.brand === null ? null : normalizeGateBrand(req.body.brand);
        } catch {
          res.status(400).json(errorResponse('请检查门禁外观设置', 400));
          return;
        }
        if (!(await setGateBrand(project, brand))) {
          res.sendStatus(404);
          return;
        }
      } else if (!['GET', 'HEAD'].includes(req.method)) {
        res.sendStatus(405);
        return;
      }
      res.json(
        successResponse({
          brand: await getGateBrand(project),
          sso: provider?.rules.has(project) ? 'required' : 'off',
        }),
      );
    } catch (error) {
      next(error);
    }
  });
  return router;
}
