import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

// Local lint rules are loaded by `.oxlintrc.json` as MJS JS plugins.
// @ts-expect-error The rule is intentionally an untyped MJS module.
import requireTextField from "../../lint-rules/require-text-field.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

tester.run(
  "require-text-field",
  requireTextField as Parameters<RuleTester["run"]>[1],
  {
    valid: [
      {
        name: "permits native types, dynamic types, and pattern validation",
        code: `
          import { Input } from "~/shared/ui/input";
          <Input type="email" />;
          <Input type={visible ? "text" : "password"} />;
          <Input type="text" pattern="[a-z]+" />;
        `,
      },
    ],
    invalid: [
      {
        name: "requires an explicit type on Input",
        code: `
          import { Input } from "~/shared/ui/input";
          <Input />;
        `,
        errors: [{ messageId: "missingType" }],
      },
      {
        name: "rejects a plain text Input",
        code: `
          import { Input } from "~/shared/ui/input";
          <Input type="text" />;
        `,
        errors: [{ messageId: "textType" }],
      },
    ],
  },
);
