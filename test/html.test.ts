import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToMarkdown, looksLikeHtml, markdownToText } from "../src/html.js";

const PAGE = `<!doctype html><html lang="en"><head><title>Example &amp; Co</title>
<style>body{color:red}</style><script>window.secret = 1;</script></head>
<body>
<nav><a href="/home">Home</a></nav>
<main>
  <h1>Main heading</h1>
  <p>First <strong>bold</strong> and <em>soft</em> text with a <a href="/docs?page=1">relative link</a>.</p>
  <ul><li>One</li><li>Two <a href="https://other.example/x">ext</a></li></ul>
  <ol><li>First</li><li>Second</li></ol>
  <pre><code>const a = 1;
const b = 2;</code></pre>
  <table><tr><th>Name</th><th>Price</th></tr><tr><td>Plan A</td><td>&euro;10</td></tr></table>
  <div hidden>hidden text</div>
  <p>Caf&#233; &#x2014; done</p>
</main>
<footer>Footer text</footer>
</body></html>`;

describe("htmlToMarkdown", () => {
  it("keeps the main content as Markdown and drops scripts, styles and hidden nodes", () => {
    const { title, markdown } = htmlToMarkdown(PAGE, {
      baseUrl: "https://example.com/start",
      onlyMainContent: true,
    });
    expect(title).toBe("Example & Co");
    expect(markdown).toContain("# Main heading");
    expect(markdown).toContain("**bold**");
    expect(markdown).toContain("_soft_");
    expect(markdown).toContain("[relative link](https://example.com/docs?page=1)");
    expect(markdown).toContain("- One");
    expect(markdown).toContain("- Two [ext](https://other.example/x)");
    expect(markdown).toContain("1. First");
    expect(markdown).toContain("2. Second");
    expect(markdown).toContain("```\nconst a = 1;\nconst b = 2;\n```");
    expect(markdown).toContain("Name | Price");
    expect(markdown).toContain("Plan A | €10");
    expect(markdown).toContain("Café — done");
    expect(markdown).not.toContain("window.secret");
    expect(markdown).not.toContain("color:red");
    expect(markdown).not.toContain("hidden text");
    expect(markdown).not.toContain("Footer text");
    expect(markdown).not.toContain("Home");
  });

  it("keeps the whole body when onlyMainContent is off", () => {
    const { markdown } = htmlToMarkdown(PAGE, { onlyMainContent: false });
    expect(markdown).toContain("Footer text");
    expect(markdown).toContain("Home");
  });

  it("drops links that are not http(s)", () => {
    const { markdown } = htmlToMarkdown('<p><a href="javascript:alert(1)">click</a></p>');
    expect(markdown).toBe("click");
  });

  it("survives malformed markup", () => {
    const { markdown } = htmlToMarkdown("<div><p>Open <b>bold <i>both</div> 3 < 4");
    expect(markdown).toContain("Open");
    expect(markdown).toContain("3 < 4");
  });
});

describe("helpers", () => {
  it("decodes named and numeric entities", () => {
    expect(decodeEntities("&lt;a&gt; &amp;&#39;&#x41;&unknown;")).toBe("<a> &'A&unknown;");
  });

  it("turns Markdown into plain text", () => {
    expect(markdownToText("# Title\n\nSee [docs](https://x.example) and **bold** `code`.")).toBe(
      "Title\n\nSee docs and bold code.",
    );
  });

  it("detects HTML", () => {
    expect(looksLikeHtml("<!DOCTYPE html><html></html>")).toBe(true);
    expect(looksLikeHtml("plain text only")).toBe(false);
  });
});
