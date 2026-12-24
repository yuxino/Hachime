import type { Request, Response } from 'express';

export function livenessHandler(_req: Request, res: Response): void {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'hachime',
  });
}

export function createReadinessHandler(
  checkDatabase: () => Promise<void | 'setup_required'>,
  reportError: (error: unknown) => void = (error) => console.error('数据库就绪检查失败', error instanceof Error ? error.name : 'UnknownError'),
) {
  return async (_req: Request, res: Response): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (await checkDatabase() === 'setup_required') {
        // The container can serve the setup wizard before a database exists.
        res.json({ status: 'setup_required', database: 'unconfigured' });
        return;
      }
      res.json({
        status: 'ok',
        database: 'connected',
      });
    } catch (error) {
      reportError(error);
      res.status(503).json({
        status: 'error',
        database: 'disconnected',
      });
    }
  };
}
