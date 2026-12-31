// Assertions through any/unknown discard the checked type of the expression.
/** @type {Record<string, string>} */
const erased = { TSAnyKeyword: 'any', TSUnknownKeyword: 'unknown' };
/** @typedef {{ typeAnnotation: { type: string } }} Assertion */
/** @typedef {{ report(diagnostic: { node: Assertion; message: string }): void }} Context */

const check = (/** @type {Context} */ context) => (/** @type {Assertion} */ node) => {
  const type = erased[node.typeAnnotation.type];
  if (type) context.report({ node, message: `Do not assert to \`${type}\`; narrow, parse or generate the type.` });
};
export default {
  meta: { name: 'ludic' },
  rules: {
    'no-erasing-assertion': {
      create: (/** @type {Context} */ context) => ({ TSAsExpression: check(context), TSTypeAssertion: check(context) }),
    },
  },
};
