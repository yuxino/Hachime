import type { Request, Response } from 'express';

export function livenessHandler(_req: Request, res: Response): void {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'mofu-api',
  });
}

export function createReadinessHandler(
  checkDatabase: () => Promise<void>,
  reportError: (error: unknown) => void = (error) => console.error('数据库就绪检查失败:', error),
) {
  return async (_req: Request, res: Response): Promise<void> => {
    try {
      await checkDatabase();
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
