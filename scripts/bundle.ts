import { build } from "vite";

// npm does not strip types under node_modules, so the package ships the command line as one module.
await build({
  configFile: false,
  logLevel: "warn",
  build: {
    ssr: "src/runtime/node/main.ts",
    outDir: "dist",
    emptyOutDir: false,
    target: "esnext",
    minify: false,
    rolldownOptions: { output: { entryFileNames: "things3.js" } },
  },
});
