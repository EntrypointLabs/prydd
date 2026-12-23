const MARKERS = [
  "REANIMATED-EXCEPTION",
  "MEASURED-LAYOUT",
  "DYNAMIC-COLOR",
  "PLATFORM-SHADOW",
  "GESTURE-DRIVEN",
  "NO-CLASSNAME",
];

// A marker counts only as a whole word, so MEASURED-LAYOUTS or
// DYNAMIC-COLOR-ISH do not pass for the real thing.
const MARKER = new RegExp(`(?<![\\w-])(?:${MARKERS.join("|")})(?![\\w-])`);

const TYPE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

/**
 * The first object literal that reaches the style prop as written: on its own,
 * as an array entry, or as a branch of `a ? b : c`, `a && b`, `a || b`, `a ?? b`.
 * A call's arguments are not followed, because the call decides what they become.
 */
function findObjectLiteral(node) {
  if (!node) return null;
  if (TYPE_WRAPPERS.has(node.type)) return findObjectLiteral(node.expression);
  switch (node.type) {
    case "ObjectExpression":
      return node;
    case "ArrayExpression":
      for (const element of node.elements) {
        const found = findObjectLiteral(element);
        if (found) return found;
      }
      return null;
    case "SpreadElement":
      return findObjectLiteral(node.argument);
    case "ConditionalExpression":
      return (
        findObjectLiteral(node.consequent) ?? findObjectLiteral(node.alternate)
      );
    case "LogicalExpression":
      return findObjectLiteral(node.left) ?? findObjectLiteral(node.right);
    default:
      return null;
  }
}

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Require an exception marker in the comment above an inline style object",
    },
    schema: [],
    messages: {
      missingMarker: `Use className instead of an inline style object. If the style is unavoidable, put one of these in a comment on the line above the style prop: ${MARKERS.join(", ")}. See apps/mobile/STYLE.md.`,
    },
  },

  create(context) {
    const { sourceCode } = context;
    let commentsByLine;

    function commentsOn(line) {
      if (!commentsByLine) {
        commentsByLine = new Map();
        for (const comment of sourceCode.getAllComments()) {
          for (let l = comment.loc.start.line; l <= comment.loc.end.line; l++) {
            if (!commentsByLine.has(l)) commentsByLine.set(l, []);
            commentsByLine.get(l).push(comment);
          }
        }
      }
      return commentsByLine.get(line) ?? [];
    }

    // Whether the line holds comments and nothing else. A JSX comment sits in
    // braces, so an opening brace before the comments and a closing one after
    // them still count. Code followed by a trailing comment does not: that
    // comment belongs to the code beside it.
    function isCommentLine(line, comments) {
      const text = sourceCode.lines[line - 1];
      const gaps = [];
      let cursor = 0;
      for (const comment of comments) {
        const from =
          comment.loc.start.line === line ? comment.loc.start.column : 0;
        const to =
          comment.loc.end.line === line ? comment.loc.end.column : text.length;
        gaps.push(text.slice(cursor, from));
        cursor = to;
      }
      const before = gaps[0];
      const between = gaps.slice(1);
      const after = text.slice(cursor);
      return (
        /^\s*\{?\s*$/.test(before) &&
        between.every((gap) => gap.trim() === "") &&
        /^\s*\}?\s*$/.test(after)
      );
    }

    function hasMarkerAbove(node) {
      let line = node.loc.start.line - 1;
      while (line >= 1) {
        const comments = commentsOn(line);
        if (comments.length === 0 || !isCommentLine(line, comments)) {
          return false;
        }
        if (comments.some((comment) => MARKER.test(comment.value))) return true;
        line = Math.min(...comments.map((c) => c.loc.start.line)) - 1;
      }
      return false;
    }

    return {
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") {
          return;
        }
        if (!node.value || node.value.type !== "JSXExpressionContainer") return;
        if (!findObjectLiteral(node.value.expression)) return;
        if (hasMarkerAbove(node)) return;
        context.report({ node, messageId: "missingMarker" });
      },
    };
  },
};
