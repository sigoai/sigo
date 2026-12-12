import { completeStreamingMarkdown } from "@sigo/streaming-render";
import { expect, test } from "vitest";

test.each([
  ["A **strong", "A **strong**"],
  ["An *emphasis", "An *emphasis*"],
  ["An _emphasis", "An _emphasis_"],
  ["A `code span", "A `code span`"],
  ["[Docs", "Docs"],
  ["[Docs](https://exa", "Docs"],
  ["[Docs](https://example.com)", "[Docs](https://example.com)"],
  ["```js\nconst x = '**literal'", "```js\nconst x = '**literal'\n```"],
  ["````md\n```\ntext\n", "````md\n```\ntext\n````"],
  ["~~~text\r\n*literal", "~~~text\r\n*literal\r\n~~~"],
  ["> ```text\n> *literal", "> ```text\n> *literal\n> ```"],
  ["- ```text\n  *literal", "- ```text\n  *literal\n  ```"],
  ["```js\n    ```", "```js\n    ```\n```"],
  ["```js\nconst x = 1\n```", "```js\nconst x = 1\n```"],
])("completes streaming Markdown %j", (source, expected) => {
  expect(completeStreamingMarkdown(source)).toBe(expected);
});
