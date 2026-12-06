module.exports = {
  plugins: ["unused-imports"],
  parserOptions: {
    parser: "@typescript-eslint/parser",
    sourceType: "module"
  },
  extends: ["plugin:vue/vue3-recommended"],
  rules: {
    "vue/max-attributes-per-line": "off",
    "vue/multi-word-component-names": "off",
    "vue/html-self-closing": "off",
    "vue/singleline-html-element-content-newline": "off",
    // The core rule does not understand TypeScript (it flags parameter names in
    // function *types*). Unused variables are reported by the type-aware
    // unused-imports/no-unused-vars below (backed by @typescript-eslint/eslint-plugin).
    "no-unused-vars": "off",
    "unused-imports/no-unused-imports": "error",
    "unused-imports/no-unused-vars": [
      "warn",
      {
        vars: "all",
        varsIgnorePattern: "^_",
        args: "after-used",
        argsIgnorePattern: "^_",
        // Same "_ means intentionally unused" convention for catch bindings.
        caughtErrorsIgnorePattern: "^_",
        // Keep the convention honest: report `_`-prefixed names that ARE used.
        reportUsedIgnorePattern: true
      }
    ]
  }
};
