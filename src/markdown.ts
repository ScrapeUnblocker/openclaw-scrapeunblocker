function plain(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/^ {0,3}#{1,6} +/gm, "")
    .replace(/^ {0,3}(?:> ?)+/gm, "")
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1");
}

/** The page's first top-level Markdown heading, as plain words. */
export function titleOf(markdown: string): string | undefined {
  const heading = /^# +(.+)$/m.exec(markdown)?.[1];
  return heading ? plain(heading).trim() || undefined : undefined;
}

/** Markdown without its markup: link and image text, headings and emphasis kept as plain words. */
export function markdownToText(markdown: string): string {
  // Odd parts are fenced code blocks, which stay as they are.
  return markdown
    .split(/^(```[^\n]*\n[\s\S]*?^```[ \t]*$)/m)
    .map((part, index) => (index % 2 ? part.replace(/^```.*$/gm, "").trim() : plain(part)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
