declare namespace Deno {
  export const env: {
    get(key: string): string | undefined;
  };
  export function serve(handler: (request: Request) => Response | Promise<Response>): {
    finished: Promise<void>;
  };
}

declare module 'npm:@supabase/server@1' {
  export interface SupabaseUser {
    id: string;
    email?: string;
  }

  export interface SupabaseAuthContext {
    user?: SupabaseUser | null;
    userClaims?: {
      sub?: string;
      id?: string;
      email?: string;
    } | null;
  }

  export interface WithSupabaseOptions {
    auth?: 'user' | 'optional' | 'none';
  }

  export function withSupabase(
    options: WithSupabaseOptions,
    handler: (request: Request, context: SupabaseAuthContext) => Response | Promise<Response>,
  ): (request: Request) => Promise<Response>;
}
