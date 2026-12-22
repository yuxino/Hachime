import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createCorsMiddleware } from '../src/middleware/cors';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';

function setup() {
  const app = express();
  const handler = vi.fn((_req, res) => res.json({ secret: true }));
  const isBoundHost = vi.fn(async (hostname) => hostname === 'custom.example.net');
  app.use(createCorsMiddleware({ adminOrigin: 'https://admin.example.com', rootDomain: 'example.com', development: false, isBoundHost }));
  app.use(createControlPlaneAuth({ adminToken: 'admin', releaseToken: 'release' }));
  app.all('*', handler);
  return { app, handler, isBoundHost };
}

describe('credentialed CORS boundary', () => {
  it('does not treat preflight or forged proxy/origin headers as authentication', async () => {
    const { app, handler } = setup();
    await request(app).options('/api/v1/admin/session')
      .set('Origin', 'https://admin.example.com').set('Access-Control-Request-Method', 'GET').expect(204);
    await request(app).get('/api/v1/admin/session').set('Origin', 'https://admin.example.com').expect(401);
    await request(app).get('/api/v1/admin/session').set('Origin', 'https://evil.example.net')
      .set('Authorization', 'Bearer admin').set('X-Forwarded-Host', 'admin.example.com').expect(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('allows the configured admin origin and rejects sibling admin origins', async () => {
    const { app } = setup();
    const response = await request(app).get('/api/v1/admin/session')
      .set('Origin', 'https://admin.example.com').set('Authorization', 'Bearer admin').expect(200);
    expect(response.headers['access-control-allow-origin']).toBe('https://admin.example.com');
    expect(response.headers.vary).toContain('Origin');
    await request(app).get('/api/v1/admin/session').set('Origin', 'https://app.example.com')
      .set('Authorization', 'Bearer admin').expect(403);
  });

  it('supports configured and verified custom hosts without inferring suffixes from Host', async () => {
    const { app } = setup();
    await request(app).post('/api/v1/auth/verify').set('Origin', 'https://app.example.com').expect(200);
    await request(app).post('/api/v1/auth/verify').set('Origin', 'https://custom.example.net').expect(200);
    await request(app).post('/api/v1/auth/verify').set('Host', 'api.attacker.net')
      .set('Origin', 'https://evil.attacker.net').expect(403);
    for (const origin of ['null', 'https://example.com.evil.net', 'ftp://app.example.com', 'http://localhost:3000']) {
      await request(app).post('/api/v1/auth/verify').set('Origin', origin).expect(403);
    }
    await request(app).post('/api/v1/auth/verify').set('Sec-Fetch-Site', 'cross-site').expect(403);
  });
});
