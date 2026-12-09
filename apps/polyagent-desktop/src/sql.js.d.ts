declare module "sql.js" {
  interface Statement {
    bind(values: Array<string | number | null>): void;
    step(): boolean;
    getAsObject(): Record<string, string | number | Uint8Array | null>;
    free(): void;
  }
  interface Database {
    run(sql: string, params?: Array<string | number | null>): Database;
    exec(sql: string): void;
    prepare(sql: string): Statement;
    export(): Uint8Array;
  }
  interface SqlJsStatic {
    Database: new (data?: Uint8Array) => Database;
  }
  interface InitOptions {
    locateFile?: (file: string) => string;
    wasmBinary?: Uint8Array | ArrayBuffer;
  }
  export default function initSqlJs(config?: InitOptions): Promise<SqlJsStatic>;
}
