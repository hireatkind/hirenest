import type { Request, Response } from 'express';

export default async function handler(req: Request, res: Response) {
  try {
    // Import the current server source so a stale local dist-server.js cannot
    // silently serve an older API than the deployed frontend.
    const { getServerApp } = await import('../server');
    const app = await getServerApp();
    return app(req, res);
  } catch (err) {
    console.error('[HireNestOS Serverless Error]:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

