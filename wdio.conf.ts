import type { Options } from "@wdio/types";

const binary = "src-tauri/target/debug/ai-playground";

export const config: Options.Testrunner = {
  runner: "local",
  maxInstances: 1,

  specs: ["./e2e/specs/**/*.e2e.ts"],
  exclude: [],

  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application: binary,
      },
      "wdio:tauriServiceOptions": {
        driverProvider: "embedded",
        captureBackendLogs: true,
      },
    },
  ],

  services: [
    [
      "tauri",
      {
        driverProvider: "embedded",
        embeddedPort: 4445,
      },
    ],
  ],

  framework: "mocha",
  mochaOpts: {
    ui: "bdd",
    timeout: 120000,
  },

  reporters: ["spec"],

  logLevel: "warn",

  beforeSession: () => {},

  afterSession: () => {},
};
