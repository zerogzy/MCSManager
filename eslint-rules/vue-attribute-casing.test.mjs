// Run with: npm run test:eslint-rules (node:test + ESLint's RuleTester)
import { describe, it } from "node:test";
import { RuleTester } from "eslint";
import vueParser from "vue-eslint-parser";
import { attributeHyphenation, vModelArgumentCamelcase } from "./vue-attribute-casing.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: vueParser, ecmaVersion: 2022, sourceType: "module" }
});

const tpl = (body) => `<template>${body}</template>`;

tester.run("attribute-hyphenation", attributeHyphenation, {
  valid: [
    tpl(`<a-select allow-clear :daemon-id="id" />`),
    // v-model arguments are not this rule's business, either casing
    tpl(`<a-tabs v-model:activeKey="k" />`),
    tpl(`<a-upload v-model:file-list="f" />`),
    // native elements are ignored by the upstream rule
    tpl(`<input maxLength="3" />`)
  ],
  invalid: [
    {
      code: tpl(`<a-select allowClear :daemonId="id" />`),
      output: tpl(`<a-select allow-clear :daemon-id="id" />`),
      errors: [{ messageId: "mustBeHyphenated" }, { messageId: "mustBeHyphenated" }]
    },
    {
      // only the prop is reported, not the v-model argument
      code: tpl(`<a-tabs v-model:activeKey="k" :tabBarGutter="4" />`),
      output: tpl(`<a-tabs v-model:activeKey="k" :tab-bar-gutter="4" />`),
      errors: [{ messageId: "mustBeHyphenated" }]
    }
  ]
});

tester.run("v-model-argument-camelcase", vModelArgumentCamelcase, {
  valid: [
    tpl(`<a-tabs v-model:activeKey="k" />`),
    tpl(`<a-modal v-model:open="o" />`),
    tpl(`<a-input v-model="v" />`),
    tpl(`<my-comp v-model:[name]="v" />`),
    // ordinary props are left to attribute-hyphenation
    tpl(`<a-select :daemon-id="id" />`)
  ],
  invalid: [
    {
      code: tpl(`<a-upload v-model:file-list="f" />`),
      output: tpl(`<a-upload v-model:fileList="f" />`),
      errors: [{ messageId: "camelCase", data: { name: "file-list", camel: "fileList" } }]
    },
    {
      code: tpl(`<a-table v-model:expanded-row-keys.trim="k" />`),
      output: tpl(`<a-table v-model:expandedRowKeys.trim="k" />`),
      errors: [{ messageId: "camelCase" }]
    }
  ]
});
