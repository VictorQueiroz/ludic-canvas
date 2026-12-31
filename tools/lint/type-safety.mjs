// Assertions through any/unknown discard the checked type of the expression.
const erased = { TSAnyKeyword: 'any', TSUnknownKeyword: 'unknown' };
const check = (context) => (node) => {
  const type = erased[node.typeAnnotation.type];
  if (type) context.report({ node, message: `Do not assert to \`${type}\`; narrow, parse or generate the type.` });
};
export default {
  meta: { name: 'ludic' },
  rules: {
    'no-erasing-assertion': {
      create: (context) => ({ TSAsExpression: check(context), TSTypeAssertion: check(context) }),
    },
  },
};
