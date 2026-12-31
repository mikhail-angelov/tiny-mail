import js from "@eslint/js";
import ts from "typescript-eslint";

export default [
  { ignores: ["src/frontend/bundle.js", "src/frontend/settings-bundle.js", "src/frontend/consent-bundle.js", "dist/**", ".build/**", ".tiny-types/**", "coverage/**"] },
  js.configs.recommended,
  { files:["scripts/*.mjs"], languageOptions:{globals:{process:"readonly",console:"readonly"}} },
  ...ts.configs.recommended,
  { files: ["**/*.ts","**/*.tsx"], rules: {
    "@typescript-eslint/consistent-type-imports": "error",
    "@typescript-eslint/no-non-null-assertion": "error"
  }}
];
