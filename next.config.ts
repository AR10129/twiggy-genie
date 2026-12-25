import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  // PGlite ships a WASM Postgres; it must be loaded from node_modules, not bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default config;
