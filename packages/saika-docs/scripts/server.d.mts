// SPDX-License-Identifier: MIT
// Types for server.mjs, which plain Node scripts also run.

export interface DocsServer {
  url: string;
  headers: Record<string, string>;
  httpCredentials: { username: string; password: string } | undefined;
  close(): boolean;
}

/** Starts `next start` or, for `static`, a file server for `directory`, and waits until it answers. */
export declare function startServer(port: number, kind?: 'next' | 'static', directory?: string): Promise<DocsServer>;
