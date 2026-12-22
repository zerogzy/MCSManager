// Project convention for attribute names on custom components in Vue templates:
//
//   - ordinary props are hyphenated:       <a-select allow-clear :daemon-id="id" />
//   - v-model arguments are camelCase:     <a-tabs v-model:activeKey="tab" />
//
// eslint-plugin-vue's `vue/attribute-hyphenation` treats `v-model:arg` exactly
// like `:prop`, so it cannot express this split. `attribute-hyphenation` below
// runs the upstream rule unchanged but drops its reports on v-model arguments;
// `v-model-argument-camelcase` then enforces camelCase for those arguments.
// Both rules autofix.

import pluginVue from "eslint-plugin-vue";

const upstream = pluginVue.rules["attribute-hyphenation"];

/** The upstream rule reports on the attribute key; for `v-model:x` that is a VDirectiveKey named "model". */
function isVModelKey(node) {
  return node?.type === "VDirectiveKey" && node.name?.name === "model";
}

export const attributeHyphenation = {
  meta: {
    ...upstream.meta,
    docs: {
      description:
        "enforce hyphenated attribute names on custom components, except v-model arguments (see v-model-argument-camelcase)"
    }
  },
  create(context) {
    // The rule context is frozen, so shadow `report` on an object that inherits
    // everything else (sourceCode, options, ...) from the real context.
    const filtered = Object.create(context, {
      report: {
        value(descriptor) {
          if (!isVModelKey(descriptor.node)) context.report(descriptor);
        }
      }
    });
    return upstream.create(filtered);
  }
};

function toCamelCase(name) {
  return name.replace(/-+([^-])/g, (_, c) => c.toUpperCase());
}

export const vModelArgumentCamelcase = {
  meta: {
    type: "suggestion",
    docs: { description: "enforce camelCase v-model arguments (v-model:activeKey, not v-model:active-key)" },
    fixable: "code",
    schema: [],
    messages: {
      camelCase: "v-model argument '{{name}}' must be camelCase: '{{camel}}'."
    }
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (!services?.defineTemplateBodyVisitor) return {};
    return services.defineTemplateBodyVisitor({
      "VAttribute[directive=true]"(node) {
        if (node.key.name.name !== "model") return;
        const arg = node.key.argument;
        // Dynamic arguments (v-model:[name]) are expressions, not names.
        if (!arg || arg.type !== "VIdentifier" || !arg.rawName.includes("-")) return;
        const camel = toCamelCase(arg.rawName);
        context.report({
          node: arg,
          messageId: "camelCase",
          data: { name: arg.rawName, camel },
          fix: (fixer) => fixer.replaceText(arg, camel)
        });
      }
    });
  }
};

export default {
  meta: { name: "mcsm" },
  rules: {
    "attribute-hyphenation": attributeHyphenation,
    "v-model-argument-camelcase": vModelArgumentCamelcase
  }
};
