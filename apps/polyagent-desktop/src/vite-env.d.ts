/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POLYAGENT_WALLET_WRITES?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
