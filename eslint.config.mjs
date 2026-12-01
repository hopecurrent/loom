// SPDX-License-Identifier: LicenseRef-Proprietary
import tseslint from "typescript-eslint";

export default tseslint.config(
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // The broker is async everywhere; a dropped promise is a lost lease.
      // node:test registers a promise it owns; every other floating promise is a bug.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", name: ["test", "it", "describe", "before", "after", "beforeEach", "afterEach"], package: "node:test" },
          ],
        },
      ],
      "@typescript-eslint/no-misused-promises": "error",
      // An adapter may satisfy a Promise-returning need without awaiting
      // anything: the interface is the contract, the body is a synchronous read.
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "off",
    },
  },
  { ignores: ["node_modules/**", "crates/**", ".repos/**", ".attic/**", ".work/**", "var/**", "scripts/**", "eslint.config.mjs"] },
);
