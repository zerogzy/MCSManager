import { describe, expect, it } from "vitest";
import { markdownToHTML } from "../safe";

// TextCard renders markdownToHTML() output with v-html, so this sanitizer is
// the only thing standing between a card's text and script execution.
describe("markdownToHTML", () => {
  it("renders ordinary markdown", () => {
    const html = markdownToHTML("# Title\n\n**bold** [link](https://example.com)");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.com">link</a>');
  });

  it("removes script tags", () => {
    const html = markdownToHTML("hello <script>alert(1)</script> world");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(1)");
  });

  it("removes event handler attributes", () => {
    const html = markdownToHTML('<img src="https://example.com/a.png" onerror="alert(1)">');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).not.toContain("onerror");
  });

  it("drops javascript: URLs", () => {
    const html = markdownToHTML("[click](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });

  it("removes tags that can embed other documents or styles", () => {
    const html = markdownToHTML(
      '<iframe src="https://example.com"></iframe><object data="x"></object><style>*{}</style><svg onload="alert(1)"></svg>'
    );
    expect(html).not.toMatch(/<(iframe|object|style|svg)/);
    expect(html).not.toContain("onload");
  });

  it("drops attributes that are not on the allow list", () => {
    const html = markdownToHTML('<a href="https://example.com" style="color:red" class="x">a</a>');
    // marked wraps the inline HTML in a paragraph
    expect(html.trim()).toBe('<p><a href="https://example.com">a</a></p>');
  });
});
