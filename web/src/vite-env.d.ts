/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_ANON_KEY: string;
}

/** web/package.json version, injected by vite.config.ts */
declare const __APP_VERSION__: string;
/** short git SHA of the build */
declare const __APP_BUILD__: string;
/** ISO time of the build */
declare const __BUILD_TIME__: string;
