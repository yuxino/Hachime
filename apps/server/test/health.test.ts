import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createReadinessHandler, livenessHandler } from '../src/middleware/health';

describe('health endpoints', () => {
  it('keeps liveness independent from the database', async () => {
    const app = express();
    app.get('/livez', livenessHandler);

    const response = await request(app).get('/livez').expect(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.service).toBe('mofu-api');
  });

  it('reports readiness only when the database check succeeds', async () => {
    const readyApp = express();
    readyApp.get('/readyz', createReadinessHandler(async () => undefined));
    await request(readyApp).get('/readyz').expect(200, {
      status: 'ok',
      database: 'connected',
    });

    const reportError = vi.fn();
    const unavailableApp = express();
    unavailableApp.get(
      '/readyz',
      createReadinessHandler(async () => {
        throw new Error('database details must stay private');
      }, reportError),
    );
    const response = await request(unavailableApp).get('/readyz').expect(503);

    expect(response.body).toEqual({ status: 'error', database: 'disconnected' });
    expect(JSON.stringify(response.body)).not.toContain('database details');
    expect(reportError).toHaveBeenCalledOnce();
  });
});
