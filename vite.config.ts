import { defineConfig } from "vite";

export default defineConfig({
  server: {
    // the local toolchain and the decompiled reference are tens of thousands of files the app never imports
    watch: { ignored: ["**/.tools/**", "**/.venv/**", "**/reference/**"] },
  },
});
