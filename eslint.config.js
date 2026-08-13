// ─────────────────────────────────────────────────────────────
// AURORA · eslint flat config
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  {
    ignores: ["dist/**", ".coverage/**", "node_modules/**", "bun.lock", "bun.lockb"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "no-constant-condition": ["error", { checkLoops: false }],
    },
  },
  prettier,
);
