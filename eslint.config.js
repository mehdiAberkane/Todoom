// Lint rules: the recommended sets of ESLint and typescript-eslint, plus the
// two classic React hooks rules (hooks called in order, effect dependencies).
// The React Compiler rules of eslint-plugin-react-hooks 7 stay off: Todoom
// doesn't use the compiler, and its refs-in-render patterns are deliberate.
// Run with `npm run lint`; the CI runs it on every push.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

const unused = ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true }];

// House rules of accessibility (TOD-255), on the JSX itself: eslint-plugin-jsx-a11y doesn't
// follow the version of ESLint used here, and these are what was missing.
const named = ":not(:has(> JSXAttribute[name.name=/^(aria-label|aria-labelledby|id)$/]))";
const inLabel = "JSXElement[openingElement.name.name='label'] ";
const field = `JSXOpeningElement[name.name=/^(input|select|textarea)$/]:not(:has(> JSXAttribute[name.name='hidden']))${named}`;
const accessible = [
  {
    selector: "JSXOpeningElement[name.name=/^(li|span|div|section|tr|td|p|img|h[1-6])$/]:has(> JSXAttribute[name.name='onClick']):not(:has(> JSXAttribute[name.name='role']))",
    message: "A click on this can't be made with the keyboard: put a <button> in it (className=\"row-open\" covers the whole row).",
  },
  { selector: `${field}:not(${inLabel}JSXOpeningElement)`, message: "A screen reader announces this field without a name: put it in a <label>, or give it an aria-label." },
  { selector: "JSXOpeningElement[name.name='button'][selfClosing=true]:not(:has(> JSXAttribute[name.name='aria-label']))", message: "This button has no text: give it an aria-label." },
];

export default tseslint.config(
  { ignores: ["dist", "dist-cli", "coverage", "src-tauri", "node_modules", "agent"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { "react-hooks": reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": unused,
      "no-restricted-syntax": ["error", ...accessible],
    },
  },
  {
    files: ["cli/**/*.ts", "server/**/*.ts", "scripts/**/*.mjs", "*.config.{js,ts}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: { "@typescript-eslint/no-unused-vars": unused },
  },
  // Past that, a file is split by subject (TOD-257).
  { files: ["cli/**/*.ts", "src/components/**/*.tsx"], rules: { "max-lines": ["error", 1500] } },
);
