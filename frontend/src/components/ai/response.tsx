"use client";

import React, { useMemo } from "react";
import ReactMarkdown, {
  Components as ReactMarkdownComponents,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

interface ResponseProps extends React.HTMLAttributes<HTMLDivElement> {
  children: string;
  parseIncompleteMarkdown?: boolean;
  className?: string;
}

/**
 * Parse and complete incomplete markdown formatting during streaming.
 * This prevents showing broken **bold, *italic, and `code` during token streaming.
 */
function parseIncompleteMarkdownContent(content: string): string {
  // Don't process empty content
  if (!content || content.length === 0) return content;

  let result = content;

  // Track code blocks to avoid modifying content inside them
  const codeBlockPattern = /```[\s\S]*?```/g;
  const codeBlocks: string[] = [];
  let codeBlockIndex = 0;

  // Extract code blocks to protect them
  result = result.replace(codeBlockPattern, (match) => {
    codeBlocks.push(match);
    return `__CODE_BLOCK_${codeBlockIndex++}__`;
  });

  // Count occurrences of formatting tokens
  const countOccurrences = (str: string, pattern: RegExp): number => {
    return (str.match(pattern) || []).length;
  };

  // Auto-complete bold (**) - must be even number
  const boldCount = countOccurrences(result, /\*\*/g);
  if (boldCount % 2 !== 0) {
    result += "**";
  }

  // Auto-complete italic (*) - check after handling bold
  // Count single asterisks not part of bold
  const singleAsterisks = result.replace(/\*\*/g, "").match(/\*/g) || [];
  if (singleAsterisks.length % 2 !== 0) {
    result += "*";
  }

  // Auto-complete strikethrough (~~)
  const strikeCount = countOccurrences(result, /~~/g);
  if (strikeCount % 2 !== 0) {
    result += "~~";
  }

  // Auto-complete inline code (`) - excluding triple backticks
  const inlineCodePattern = /(?<!`)`(?!`)/g;
  const inlineCodeCount = countOccurrences(result, inlineCodePattern);
  if (inlineCodeCount % 2 !== 0) {
    result += "`";
  }

  // Check for incomplete code blocks (odd number of ```)
  const incompleteCodeBlockCount = countOccurrences(result, /```/g);
  if (incompleteCodeBlockCount % 2 !== 0) {
    // Don't add closing backticks, just let it render incomplete
    // The code block is still being typed
  }

  // Hide incomplete links [text( without closing )
  // This is a simple approach - hide unfinished link syntax
  result = result.replace(/\[[^\]]*\]\([^)]*$/g, "");

  // Hide incomplete images ![text( without closing )
  result = result.replace(/!\[[^\]]*\]\([^)]*$/g, "");

  // Restore code blocks
  codeBlocks.forEach((block, index) => {
    result = result.replace(`__CODE_BLOCK_${index}__`, block);
  });

  return result;
}

/**
 * Streaming-optimized markdown renderer for AI responses.
 * Handles incomplete formatting during token-by-token streaming.
 */
export function Response({
  children,
  parseIncompleteMarkdown = true,
  className,
  ...props
}: ResponseProps) {
  // Process content for streaming optimization
  const processedContent = useMemo(() => {
    if (!parseIncompleteMarkdown) return children;
    return parseIncompleteMarkdownContent(children);
  }, [children, parseIncompleteMarkdown]);

  // Custom components for markdown rendering
  const components: ReactMarkdownComponents = useMemo(
    () => ({
      // Links - open in new tab
      a: ({ href, children }) => (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2 hover:text-primary/80 transition-colors"
        >
          {children}
        </a>
      ),
      // Code blocks with syntax highlighting wrapper
      pre: ({ children }) => (
        <pre className="bg-zinc-900 dark:bg-zinc-950 text-zinc-100 rounded-lg p-4 overflow-x-auto my-3 text-sm font-mono border border-zinc-800 whitespace-pre w-full">
          {children}
        </pre>
      ),
      // Inline code
      code: ({ className: codeClassName, children, ...codeProps }) => {
        const isInline = !codeClassName;
        return isInline ? (
          <code
            className="bg-muted px-1.5 py-0.5 rounded text-sm font-mono text-foreground"
            {...codeProps}
          >
            {children}
          </code>
        ) : (
          <code
            className={cn("text-sm font-mono", codeClassName)}
            {...codeProps}
          >
            {children}
          </code>
        );
      },
      // Paragraphs
      p: ({ children }) => (
        <p className="mb-3 last:mb-0 leading-relaxed">{children}</p>
      ),
      // Lists
      ul: ({ children }) => (
        <ul className="list-disc list-outside ml-6 mb-3 space-y-1.5">
          {children}
        </ul>
      ),
      ol: ({ children }) => (
        <ol className="list-decimal list-outside ml-6 mb-3 space-y-1.5">
          {children}
        </ol>
      ),
      li: ({ children }) => <li className="leading-relaxed">{children}</li>,
      // Headings
      h1: ({ children }) => (
        <h1 className="text-xl font-bold mb-3 mt-4 first:mt-0">{children}</h1>
      ),
      h2: ({ children }) => (
        <h2 className="text-lg font-bold mb-2 mt-3 first:mt-0">{children}</h2>
      ),
      h3: ({ children }) => (
        <h3 className="text-base font-semibold mb-2 mt-3 first:mt-0">
          {children}
        </h3>
      ),
      h4: ({ children }) => (
        <h4 className="text-sm font-semibold mb-2 mt-2 first:mt-0">
          {children}
        </h4>
      ),
      // Strong/Bold
      strong: ({ children }) => (
        <strong className="font-semibold">{children}</strong>
      ),
      // Emphasis/Italic
      em: ({ children }) => <em className="italic">{children}</em>,
      // Blockquote
      blockquote: ({ children }) => (
        <blockquote className="border-l-3 border-primary/40 pl-4 py-1 my-3 italic text-muted-foreground bg-muted/30 rounded-r">
          {children}
        </blockquote>
      ),
      // Horizontal rule
      hr: () => <hr className="border-border my-4" />,
      // Tables
      table: ({ children }) => (
        <div className="overflow-x-auto my-3 rounded-lg border border-border">
          <table className="min-w-full text-sm">{children}</table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className="bg-muted/50">{children}</thead>
      ),
      tbody: ({ children }) => (
        <tbody className="divide-y divide-border">{children}</tbody>
      ),
      tr: ({ children }) => <tr>{children}</tr>,
      th: ({ children }) => (
        <th className="px-3 py-2 text-left font-medium text-foreground">
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className="px-3 py-2 text-muted-foreground">{children}</td>
      ),
    }),
    []
  );

  return (
    <div
      className={cn(
        "prose prose-sm dark:prose-invert max-w-full text-foreground break-words",
        className
      )}
      {...props}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {processedContent}
      </ReactMarkdown>
    </div>
  );
}

export default Response;
