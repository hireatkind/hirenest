import type { Request, Response } from 'express';

export default async function handler(req: Request, res: Response) {
  try {
    // The build generates this bundle from the same server.ts commit as the UI.
    // Keep the import inside the handler so deployment errors return JSON.
    const { getServerApp } = await import('../dist-server.js');
    const app = await getServerApp();
    return app(req, res);
  } catch (err) {
    console.error('[HireNestOS Serverless Error]:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

